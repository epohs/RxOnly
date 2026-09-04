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
     Public API
     ------------------------------------------ */

  R.map = {
    is_available: is_available,
    load_libraries: load_libraries,
  };

})();
