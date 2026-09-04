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
     Markers
     ------------------------------------------ */

  /* A node's colour is its node number, and that is the official apps' rule rather
     than one invented here: Android paints `Color(nodeNum | 0xFF000000)` and iOS the
     same bytes, so the low 24 bits of the number are the RGB. The id in the archive
     is the number in hex with a "!" in front, which makes the colour its last six
     characters and means a reader who knows a node from their phone sees the same
     circle here. Text is black or white by the relative luminance of that colour,
     which is also what the apps do, and is why a dark node reads as well as a
     bright one. */
  function node_colour(node_id) {
    var hex = String(node_id || "").replace(/^!/, "").slice(-6);

    if (!/^[0-9a-f]{6}$/i.test(hex)) {
      return { background: "#888888", text: "#000000" };
    }

    var r = parseInt(hex.slice(0, 2), 16);
    var g = parseInt(hex.slice(2, 4), 16);
    var b = parseInt(hex.slice(4, 6), 16);

    // sRGB relative luminance, the WCAG form. 0.5 is where the apps switch too.
    function channel(v) {
      v = v / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    var luminance = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

    return {
      background: "#" + hex,
      text: luminance > 0.5 ? "#000000" : "#ffffff",
    };
  }


  /* What goes in the circle. The short name is what the mesh gave the node and is
     four characters at most; a node with only a long name gets the last four of its
     id, which is what Meshtastic itself uses as a default short name. */
  function marker_label(node) {
    if (node.short_name) {
      return node.short_name;
    }
    return String(node.node_id || "").replace(/^!/, "").slice(-4);
  }


  var MARKER_SIZE = 36;


  /* One Leaflet marker for one node. The icon is a divIcon so that the circle is
     CSS and the label is text, rather than an image per node -- there are 173 of
     them and three colours' worth of PNGs would not do. Colours are inline through
     the CSSOM rather than a class per node because there is one per node: `style`
     properties set from script are not inline styles for the policy's purposes,
     the same mechanism Leaflet itself positions everything with. */
  function build_marker(L, node) {
    var colours = node_colour(node.node_id);

    var icon = L.divIcon({
      className: "node-marker",
      iconSize: [MARKER_SIZE, MARKER_SIZE],
      html: "",
    });

    var marker = L.marker([node.latitude, node.longitude], {
      icon: icon,
      title: node.long_name || node.short_name || node.node_id,
      keyboard: true,
    });

    marker.on("add", function() {
      var element = marker.getElement();
      if (!element) return;
      element.textContent = marker_label(node);
      element.style.backgroundColor = colours.background;
      element.style.color = colours.text;
    });

    marker.rx_node = node;
    return marker;
  }


  /* ------------------------------------------
     The popup, on a node's own map
     ------------------------------------------ */

  function popup_row(label, value) {
    if (value == null || value === "") {
      return "";
    }
    return "<tr><th scope=\"row\">" + R.escape_html(label) + "</th><td>" +
      R.escape_html(String(value)) + "</td></tr>";
  }


  /* The eight fields the detail page shows first, and then the way out to
     OpenStreetMap that "View on map" used to be. Built as a string because that is
     what bindPopup takes; every value passes through escape_html, since a long name
     is text the mesh sent and is not trusted to be inert. */
  function popup_html(node) {
    var osm = "https://www.openstreetmap.org/?mlat=" + encodeURIComponent(node.latitude) +
      "&mlon=" + encodeURIComponent(node.longitude) + "#map=15";

    return "<table class=\"node-popup\">" +
      popup_row("Name", node.long_name) +
      popup_row("Short name", node.short_name) +
      popup_row("Node ID", node.node_id) +
      popup_row("Hardware", node.hardware) +
      popup_row("Role", node.role) +
      popup_row("First seen", R.format_timestamp(node.first_seen)) +
      popup_row("Last seen", R.format_timestamp(node.last_seen)) +
      popup_row("Hops away", node.hops_away) +
      "</table>" +
      "<p class=\"node-popup-link\"><a href=\"" + osm + "\" target=\"_blank\" " +
      "rel=\"noopener noreferrer\">View in OpenStreetMap</a></p>";
  }


  /* ------------------------------------------
     The filter
     ------------------------------------------ */

  // Font Awesome Free 6.7.2 "filter" (solid), CC BY 4.0. The notice is in the
  // README and on the header icon's markup; this is the same icon set.
  var FILTER_ICON_PATH = "M3.9 54.9C10.5 40.9 24.5 32 40 32l432 0c15.5 0 29.5 8.9 36.1 " +
    "22.9s4.6 30.5-5.2 42.5L320 320.9 320 448c0 12.1-6.8 23.2-17.7 28.6s-23.8 4.3-33.5-3l-64-48" +
    "c-8.1-6-12.8-15.5-12.8-25.6l0-79.1L9 97.3C-.7 85.4-2.8 68.8 3.9 54.9z";

  var MAX_HOPS = 7;

  // What the panel holds. Reset to this on every open of the whole map, on purpose:
  // a filter left on from last time is a map that is quietly missing nodes with
  // nothing on screen saying so, and the control is one tap away.
  function default_filter() {
    return { online: false, hops: 0 };  // 0 is "All"
  }

  var filter = default_filter();
  var online_window_seconds = null;


  /* Which of `nodes` the filter lets through. Hops is "this many or fewer", and a
     node with no hop count is out whenever a number is set: NULL means never
     measured, not zero, and a never-measured node is not known to be within reach
     of anything. Only "All" shows it. */
  function apply_filter(nodes) {
    return nodes.filter(function(node) {
      if (filter.online && !node.online) {
        return false;
      }
      if (filter.hops > 0) {
        if (node.hops_away == null || node.hops_away > filter.hops) {
          return false;
        }
      }
      return true;
    });
  }


  function hours_label() {
    if (!online_window_seconds) {
      return "Online";
    }
    var hours = online_window_seconds / 3600;
    return "Online (" + (Number.isInteger(hours) ? hours : hours.toFixed(1)) + "h)";
  }


  function svg_icon(path_d, view_box) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", view_box);
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", path_d);
    svg.appendChild(path);
    return svg;
  }


  /* A Leaflet control rather than a div of ours floated over the map. The control
     system already answers where the corner is, what stacks above what, and -- the
     part that is easy to get wrong by hand -- that a click, scroll or drag inside
     the panel is not a click, scroll or drag on the map underneath it. */
  var FilterControl = null;

  function filter_control_class(L, on_change) {
    return L.Control.extend({
      options: { position: "bottomright" },

      onAdd: function() {
        var root = L.DomUtil.create("div", "map-filter");

        var toggle = L.DomUtil.create("button", "map-filter-toggle", root);
        toggle.type = "button";
        toggle.setAttribute("aria-label", "Filter nodes");
        toggle.setAttribute("aria-expanded", "false");
        toggle.appendChild(svg_icon(FILTER_ICON_PATH, "0 0 512 512"));

        var panel = L.DomUtil.create("div", "map-filter-panel", root);
        panel.hidden = true;

        // Online
        var online_label = L.DomUtil.create("label", "map-filter-row", panel);
        var online_input = L.DomUtil.create("input", "", online_label);
        online_input.type = "checkbox";
        online_input.checked = filter.online;
        online_label.appendChild(document.createTextNode(" " + hours_label()));

        // Hops
        var hops_row = L.DomUtil.create("div", "map-filter-row", panel);
        var hops_label = L.DomUtil.create("label", "", hops_row);
        hops_label.textContent = "Hops: ";
        var hops_value = L.DomUtil.create("output", "map-filter-hops-value", hops_label);
        var hops_input = L.DomUtil.create("input", "map-filter-hops", hops_row);
        hops_input.type = "range";
        hops_input.min = "0";
        hops_input.max = String(MAX_HOPS);
        hops_input.step = "1";
        hops_input.value = String(filter.hops);
        hops_input.setAttribute("aria-label", "Maximum hops");

        function render_hops() {
          hops_value.textContent = filter.hops === 0 ? "All" : String(filter.hops);
        }
        render_hops();

        L.DomEvent.on(toggle, "click", function() {
          panel.hidden = !panel.hidden;
          toggle.setAttribute("aria-expanded", panel.hidden ? "false" : "true");
          root.classList.toggle("map-filter-open", !panel.hidden);
        });

        L.DomEvent.on(online_input, "change", function() {
          filter.online = online_input.checked;
          on_change();
        });

        /* Two events, two jobs. `input` fires for every pixel of a drag and only
           moves the readout, which is free. `change` fires once when the thumb is
           released and is what redraws: a redraw is 175 markers rebuilt into the
           cluster layer, and doing that per pixel is exactly the kind of work a
           phone against the pi would feel. Keyboard steps fire both, so arrow keys
           still redraw on each step, which is one marker set per keypress. */
        L.DomEvent.on(hops_input, "input", function() {
          filter.hops = parseInt(hops_input.value, 10) || 0;
          render_hops();
        });

        L.DomEvent.on(hops_input, "change", function() {
          filter.hops = parseInt(hops_input.value, 10) || 0;
          on_change();
        });

        // Nothing that happens inside this box is meant for the map.
        L.DomEvent.disableClickPropagation(root);
        L.DomEvent.disableScrollPropagation(root);

        return root;
      },
    });
  }


  var filter_control = null;


  /* ------------------------------------------
     The whole map
     ------------------------------------------ */

  function map_nodes_url() {
    return dom_elements.body.dataset.apiMapNodesUrl || "/api/map/nodes";
  }


  /* The one snapshot the map draws from. Fetched on every open rather than kept,
     because the map does not poll and a reader who leaves and comes back an hour
     later would otherwise see the mesh as it was an hour ago with no sign of it. It
     is 40 KB and the endpoint is cheap. */
  async function fetch_map_nodes() {
    var response = await fetch(map_nodes_url());
    var payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Could not load the map's nodes");
    }
    return payload;
  }


  // The clustered layer on the whole map. Rebuilt from `all_nodes` whenever the
  // filter changes; the plugin owns everything about how the markers gather and
  // split, and this file owns only which markers are in it.
  var cluster_layer = null;
  var all_nodes = [];


  /* Cluster bubbles are a divIcon too, and only the count and a size class come
     from here: the plugin decides when to cluster, what a cluster contains and how
     it splits, and animates all of it. Three sizes rather than a continuous scale
     because the eye reads "a few", "some" and "many" and nothing finer. */
  function cluster_icon(L, cluster) {
    var count = cluster.getChildCount();
    var size = count < 10 ? "small" : count < 50 ? "medium" : "large";

    return L.divIcon({
      html: "<span>" + count + "</span>",
      className: "node-cluster node-cluster-" + size,
      iconSize: null,
    });
  }


  function build_cluster_layer(L) {
    return L.markerClusterGroup({
      iconCreateFunction: function(cluster) { return cluster_icon(L, cluster); },
      // Nodes on this mesh share exact coordinates in their dozens -- Meshtastic
      // rounds positions on a channel, so six nodes on one point is ordinary. At
      // the maximum zoom nothing can separate them but this, which fans them out
      // on legs so that each is still a thing that can be clicked.
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      maxClusterRadius: 60,
    });
  }


  /* Every marker on the whole map leaves the map: the node's detail page is where
     the rest of what the archive knows lives, and a popup here would be a second,
     smaller copy of it. */
  function on_full_map_marker_click(event) {
    var node = event.target.rx_node;
    if (node) {
      location.hash = "node/" + node.node_id;
    }
  }


  /* Puts `nodes` on the whole map and nothing else. Called with the full list on
     open and with a subset whenever the filter changes; clearing and refilling one
     layer is the plugin's own bulk path and is what keeps a filter change from
     costing a marker-by-marker animation. */
  function draw_nodes(L, nodes) {
    cluster_layer.clearLayers();

    var markers = nodes.map(function(node) {
      var marker = build_marker(L, node);
      marker.on("click", on_full_map_marker_click);
      return marker;
    });

    cluster_layer.addLayers(markers);
  }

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

    var first_open = !full_map;

    // Every open starts unfiltered; see default_filter. The control is rebuilt so
    // its inputs show that, rather than the panel remembering what the map forgot.
    filter = default_filter();

    if (first_open) {
      full_map = build_map(L, container, {}).setView(FALLBACK_CENTRE, FALLBACK_ZOOM);
      cluster_layer = build_cluster_layer(L);
      full_map.addLayer(cluster_layer);
      FilterControl = filter_control_class(L, function() {
        draw_nodes(L, apply_filter(all_nodes));
      });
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

    try {
      var payload = await fetch_map_nodes();
      all_nodes = payload.nodes;
      online_window_seconds = payload.meta.online_window_seconds;
    } catch (error) {
      console.error("Map nodes failed to load:", error);
      all_nodes = [];
    }

    // Rebuilt rather than reset in place, so the label can carry the window the
    // payload just reported and the inputs start from the defaults above.
    if (filter_control) {
      full_map.removeControl(filter_control);
    }
    filter_control = new FilterControl();
    full_map.addControl(filter_control);

    draw_nodes(L, apply_filter(all_nodes));

    /* Fit the view to the mesh, once, and let the plugin say where the mesh is.
       Only on first open: a reader who zoomed into their street, left for a node
       page and came back would otherwise be thrown back out to the whole state,
       which is the map forgetting what they were doing. */
    if (first_open && all_nodes.length) {
      full_map.fitBounds(cluster_layer.getBounds(), { padding: [24, 24] });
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

    /* One marker, and the marker is the way to the rest: clicking it opens the
       node's details and the OpenStreetMap link in a popup. Leaflet's popup, not
       a panel of ours -- it anchors to the marker, pans into view, closes on the
       map click and on Escape, and does all of that on a phone. */
    build_marker(L, data)
      .bindPopup(popup_html(data), { maxWidth: 320 })
      .addTo(node_map);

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
