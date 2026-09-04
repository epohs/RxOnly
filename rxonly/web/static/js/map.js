/* ============================================
   RxOnly - Map Module
   ============================================
   Fetching the map libraries on demand, and
   nothing else yet. The map views, markers and
   filter panel land on top of this.
   ============================================ */

(function() {
  "use strict";

  var R = window.RxOnly;
  var app_state = R.app_state;
  var dom_elements = R.dom_elements;


  /* ------------------------------------------
     Loading the libraries
     ------------------------------------------ */

  /* Leaflet and its clustering plugin are 182 KB of JavaScript and 12 KB of CSS,
     and most visits never open a map. So they are not in the bundle every reader
     downloads: they are fetched the first time somebody asks for a map, which is
     the only dynamic script load in this app.

     Both URLs come off <body> as data attributes, written there by the dashboard
     from the build manifest. They cannot be built here — the filenames carry a
     content hash and url_for does not exist in a browser — and they are absent
     when the map is switched off or the assets have never been built, which is
     what is_available() reports.

     Nothing about this needs a CSP concession. The bundle is served from this
     origin, so `script-src 'self'` already permits it; the only thing a map costs
     that policy is `img-src`, for the tiles. */

  // The one in-flight-or-settled promise, so that a reader who opens the map,
  // leaves and opens it again fetches nothing the second time. Cleared on failure
  // rather than kept, because a bundle that failed on a dropped connection should
  // be retried when the reader asks again and not remembered as broken forever.
  var libraries_promise = null;


  function bundle_urls() {
    var body = document.body;

    return {
      css: body.dataset.mapCssUrl || null,
      js: body.dataset.mapJsUrl || null,
    };
  }


  function is_available() {
    var urls = bundle_urls();

    return !!(urls.css && urls.js);
  }


  function load_stylesheet(href) {
    return new Promise(function(resolve, reject) {
      var link = document.createElement("link");

      link.rel = "stylesheet";
      link.type = "text/css";
      link.href = href;
      link.onload = function() { resolve(); };
      link.onerror = function() { reject(new Error("Could not load " + href)); };

      document.head.appendChild(link);
    });
  }


  function load_script(src) {
    return new Promise(function(resolve, reject) {
      var script = document.createElement("script");

      script.src = src;
      script.onload = function() { resolve(); };
      script.onerror = function() { reject(new Error("Could not load " + src)); };

      document.head.appendChild(script);
    });
  }


  /* Resolves with Leaflet's L, once. The stylesheet and the script are requested
     together rather than in sequence: neither waits on the other, and a map drawn
     before its CSS arrives is a stack of unpositioned tiles.

     The check afterwards is not ceremony. Both files answer 200 as long as
     something is at the URL, so a stale manifest naming a bundle that is no longer
     what it says would load cleanly and then fail later, inside whichever view
     first reached for a marker. Asking for `markerClusterGroup` specifically tests
     the second half of the bundle, which is the half with no banner of its own and
     the half a truncated concatenation would lose. */
  function load_libraries() {
    if (libraries_promise) {
      return libraries_promise;
    }

    var urls = bundle_urls();

    if (!urls.css || !urls.js) {
      return Promise.reject(new Error(
        "No map bundle: the map is switched off, or the assets have not been built."
      ));
    }

    libraries_promise = Promise.all([
      load_stylesheet(urls.css),
      load_script(urls.js),
    ]).then(function() {
      if (!window.L || !window.L.markerClusterGroup) {
        throw new Error("The map bundle loaded but Leaflet is not on it.");
      }

      return window.L;
    }).catch(function(error) {
      libraries_promise = null;
      throw error;
    });

    return libraries_promise;
  }


  /* ------------------------------------------
     The tile layer
     ------------------------------------------ */

  /* One hostname, no {s} subdomain rotation: the a/b/c form the older tile URLs
     rotated through is retired, and this is the host `img-src` names. Changing it
     means changing OSM_TILE_ORIGIN in rxonly/web/__init__.py in the same commit,
     or the tiles are refused and the map draws empty.

     OpenStreetMap's tile policy asks for attribution, and Leaflet's own control
     supplies the "Leaflet" half, so between them the corner credits both. It is
     moved to the bottom left because the bottom right is where a filter control
     will sit. */
  var TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  var TILE_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var MAX_ZOOM = 19;

  // Where the whole map starts before it has anything to fit itself to. Markers
  // land in the next step and will replace this with the bounds of the mesh.
  var FALLBACK_CENTRE = [35.59, -82.55];
  var FALLBACK_ZOOM = 9;

  // Close enough to read a street, which is the useful scale for one node whose
  // position the mesh has already rounded off.
  var NODE_ZOOM = 13;


  function build_map(L, element, options) {
    var map = L.map(element, options);

    L.tileLayer(TILE_URL, {
      maxZoom: MAX_ZOOM,
      attribution: TILE_ATTRIBUTION,
    }).addTo(map);

    map.attributionControl.setPosition("bottomleft");

    return map;
  }


  /* ------------------------------------------
     The whole map
     ------------------------------------------ */

  // Built once and kept. Its container is a fixed sibling of .app-layout that no
  // other view overwrites, so re-showing it costs an invalidateSize rather than a
  // second Leaflet instance and a second set of tiles.
  var full_map = null;


  async function show_map_view() {
    var container = document.getElementById("map-view");

    if (!container || !is_available()) {
      return false;
    }

    var L;
    try {
      L = await load_libraries();
    } catch (error) {
      console.error("Map libraries failed to load:", error);
      return false;
    }

    R.save_read_position_before_leave();
    R.clear_saved_scroll_position();
    R.clear_sidebar_active();

    app_state.current_view = "map";
    app_state.current_channel_index = null;
    app_state.current_channel_name = null;
    app_state.current_channel_url = null;
    app_state.current_peer = null;
    app_state.current_node_url = null;

    leave_node_map();

    dom_elements.body.classList.add("viewing-map");
    container.removeAttribute("hidden");

    if (!full_map) {
      full_map = build_map(L, container, {}).setView(FALLBACK_CENTRE, FALLBACK_ZOOM);
    } else {
      /* Leaflet keeps a map's size on a resize listener of its own, and that
         listener is the reason this is the only re-measure written by hand: a
         window resized while the map was `hidden` reports zero, so the one change
         Leaflet cannot see is the one that just happened on the line above.

         Nothing forces a reflow first. invalidateSize reads offsetWidth off the
         container, which is itself a layout-flushing read, so doing it twice only
         costs a second one. */
      full_map.invalidateSize();
    }

    return true;
  }


  /* ------------------------------------------
     One node
     ------------------------------------------ */

  // Not kept, unlike the one above. This map lives inside .main-content, which
  // every other view rewrites wholesale — so the container is destroyed under it
  // and the instance has to be told, or it keeps its listeners on a detached node.
  var node_map = null;


  function leave_node_map() {
    if (node_map) {
      node_map.remove();
      node_map = null;
    }
  }


  async function show_node_map_view(node_id) {
    if (!is_available()) {
      return false;
    }

    var node_url = R.build_node_url(node_id);

    var data;
    try {
      var response = await fetch(node_url);
      data = await response.json();
      if (!response.ok) {
        return false;
      }
    } catch (error) {
      console.error("Could not load the node for its map:", error);
      return false;
    }

    // A node with no position has no map, and this is reachable: the "View on map"
    // link only appears when both coordinates are present, but the hash it sets is
    // a URL somebody can keep. False sends the router to the dashboard, which is
    // what it does for every other route that cannot be honoured.
    if (data.latitude == null || data.longitude == null) {
      return false;
    }

    var L;
    try {
      L = await load_libraries();
    } catch (error) {
      console.error("Map libraries failed to load:", error);
      return false;
    }

    R.save_read_position_before_leave();
    leave_full_map();
    leave_node_map();

    app_state.previous_view = app_state.current_view;
    // Deliberately not "node": the slow poll repopulates node detail into
    // .main-content whenever the current view is that, which here would tear the
    // map out from under itself every twenty seconds.
    app_state.current_view = "node_map";
    app_state.current_node_url = node_url;
    dom_elements.app_layout.classList.add("viewing-detail");
    R.clear_sidebar_active();

    R.set_breadcrumbs([
      { label: "Dashboard", href: "/", view: "home" },
      {
        label: data.long_name || data.short_name || data.node_id,
        href: "#node/" + node_id,
        view: "node",
        hash: "node/" + node_id,
      },
      { label: "Map", href: "#map/" + node_id, view: "node_map" },
    ]);

    dom_elements.main_content.innerHTML = "";

    var element = document.createElement("div");
    element.className = "node-map rx-map";
    dom_elements.main_content.appendChild(element);

    node_map = build_map(L, element, {}).setView(
      [data.latitude, data.longitude], NODE_ZOOM
    );

    return true;
  }


  /* ------------------------------------------
     Leaving
     ------------------------------------------ */

  function leave_full_map() {
    dom_elements.body.classList.remove("viewing-map");

    var container = document.getElementById("map-view");
    if (container) {
      container.setAttribute("hidden", "");
    }
  }


  /* Called by the router before it dispatches anything that is not a map, so that
     one place is responsible for putting the page back. Both halves are safe to
     run when neither is showing, which is most of the time. */
  function leave() {
    leave_full_map();
    leave_node_map();
  }


  /* ------------------------------------------
     Public API
     ------------------------------------------ */

  R.map = {
    is_available: is_available,
    load_libraries: load_libraries,
    show_map_view: show_map_view,
    show_node_map_view: show_node_map_view,
    leave: leave,
  };

})();
