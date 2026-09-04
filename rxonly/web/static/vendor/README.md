# Vendored map libraries

The only third-party code this project ships. Everything else under `static/` is
written here.

Checked in rather than installed, for the same reason the Content-Security-Policy
says `script-src 'self'`: this app serves what it runs. A build step that fetched
these at deploy time would put a network dependency between a `git pull` on the pi
and a working site, and a CDN reference would put one between a reader and a host
nobody here controls. Map *tiles* are the single exception to that and are argued
for where they are conceded, in `content_security_policy()`.

| File | Version | Upstream | Licence |
|---|---|---|---|
| `leaflet-1.9.4.js` | 1.9.4 | https://leafletjs.com | BSD 2-Clause |
| `leaflet-1.9.4.css` | 1.9.4 | https://leafletjs.com | BSD 2-Clause |
| `leaflet.markercluster-1.5.3.js` | 1.5.3 | https://github.com/Leaflet/Leaflet.markercluster | MIT |
| `MarkerCluster-1.5.3.css` | 1.5.3 | https://github.com/Leaflet/Leaflet.markercluster | MIT |

Fetched from cdnjs at the version named in each filename. SHA-256 of what was
fetched, so a later reader can tell an upgrade from an edit:

    db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a  leaflet-1.9.4.js
    a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6  leaflet-1.9.4.css
    1e4e1d22972a3926f48598e0caf14e3fe7049835d428a344fed4f9e3665b3508  leaflet.markercluster-1.5.3.js
    614dea0a98ff3f4ead74f04918f6b1d1b9ba435c25b5fc23b21a394d1e3e4d87  MarkerCluster-1.5.3.css

The version is in each filename so that an upgrade is a rename in a diff rather
than a change to bytes nobody reads. `build_assets.py` names these four paths
explicitly, so bumping a version means editing the build script — which is the
point, an upgrade being a decision rather than something a wildcard picks up.

## What is deliberately not here

**`MarkerCluster.Default.css`.** The plugin's stock cluster styling is three
hardcoded greens and yellows. Clusters here are styled from the theme's own custom
properties, in `rxonly.css`, so that they answer to dark and light mode like
everything else on the page. The file above it, `MarkerCluster-1.5.3.css`, is the
structural half — the transitions that make a cluster split and gather — and that
is kept.

**Leaflet's `images/`.** `leaflet-1.9.4.css` refers to three PNGs: two for the
layers control and one that `L.Icon.Default` reads a path out of. This app has no
layers control, and every marker it creates passes an explicit `divIcon`, so
neither rule ever matches an element and no browser asks for the files. A marker
that ever renders as a broken image is a marker somebody forgot to give an icon,
and that is the right way to find out.

**A minified Leaflet stylesheet.** `build_assets.py` minifies this one along with
the app's own, so the shipped bytes are minified; the copy here is upstream's, in
the form upstream published it. The two JavaScript files are already minified
builds and are concatenated as-is rather than run through `rjsmin` a second time.

## Attribution

`leaflet-1.9.4.js` carries its own `@preserve` banner and keeps it through the
build. `leaflet.markercluster-1.5.3.js` carries none at all, so `build_assets.py`
writes one over the bundle naming both libraries and their licences. The map's own
attribution control credits Leaflet and OpenStreetMap on the page itself, and the
project README names both.
