#!/usr/bin/env python3
"""
Build script for minified frontend assets.

This script:
- Minifies CSS and JavaScript sources under rxonly/web/static
- Bundles the vendored map libraries under static/vendor into map-<HASH>.min.{css,js}
- Generates content-hashed filenames (rxonly-<HASH>.min.{css,js})
- Records the active asset paths in static/asset-manifest.json
- Removes previous hashed builds

Used during development to ensure cache busting and a single
authoritative asset version.
"""


from __future__ import annotations

import hashlib
import logging
import sys

from pathlib import Path

import rcssmin
import rjsmin

# Allow imports from the project root
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from rxonly.config import Config
from rxonly.web.assets import MANIFEST_PATH, STATIC_DIR, write_manifest


CSS_DIR = STATIC_DIR / "css"
JS_DIR = STATIC_DIR / "js"
VENDOR_DIR = STATIC_DIR / "vendor"

CSS_SOURCE = CSS_DIR / "rxonly.css"
JS_SOURCES = [
  JS_DIR / "rxonly.js",
  JS_DIR / "messages.js",
  JS_DIR / "nodes.js",
  JS_DIR / "map.js",
  JS_DIR / "views.js",
]

# The vendored map libraries, in load order, and the order is a dependency rather
# than a preference: the clustering plugin registers itself onto the `L` global that
# leaflet.js defines, so concatenating them the other way round throws on load.
#
# Named at their exact versions, so bumping one is an edit to this file and shows up
# in a diff as a rename. A glob over static/vendor would upgrade whatever somebody
# happened to drop in there. See static/vendor/README.md for where these came from
# and what was deliberately left out of the pair.
MAP_JS_SOURCES = [
  VENDOR_DIR / "leaflet-1.9.4.js",
  VENDOR_DIR / "leaflet.markercluster-1.5.3.js",
]
MAP_CSS_SOURCES = [
  VENDOR_DIR / "leaflet-1.9.4.css",
  VENDOR_DIR / "MarkerCluster-1.5.3.css",
]

# Written over the map bundles because one of the four files above has no copyright
# notice of its own. leaflet.js opens with an `@preserve` banner and keeps it through
# a concatenation that minifies nothing; leaflet.markercluster.js, as published,
# opens with `!function(` and nothing else. Attribution that depends on which
# upstream remembered a banner is attribution by accident, so the bundle carries its
# own and names both.
MAP_BANNER = """/*!
 * Third-party map libraries, bundled and served by RxOnly.
 *
 * Leaflet 1.9.4 -- https://leafletjs.com -- BSD 2-Clause
 *   (c) 2010-2023 Volodymyr Agafonkin, (c) 2010-2011 CloudMade
 * Leaflet.markercluster 1.5.3 -- https://github.com/Leaflet/Leaflet.markercluster -- MIT
 *   (c) 2012 David Leaver
 *
 * Full licence texts ship beside the sources, in static/vendor/.
 */"""

LOG_FORMAT = "[%(levelname)s] %(message)s"




def content_hash(data: str) -> str:
  """Return a short uppercase hash of the given string content."""
  return hashlib.sha256(data.encode("utf-8")).hexdigest()[:8].upper()




def cleanup_old(directory: Path, prefix: str, suffix: str, keep: str) -> None:
  """Remove previous minified files, keeping only the current build."""
  for f in directory.iterdir():
    if f.name == keep:
      continue
    if f.name.startswith(prefix) and f.name.endswith(suffix):
      f.unlink()
      logging.info("Removed old asset: %s", f.name)




def build_css() -> str:
  """Minify CSS source and return the hashed filename."""
  source = CSS_SOURCE.read_text(encoding="utf-8")
  minified = rcssmin.cssmin(source)

  hashed = content_hash(minified)
  filename = f"rxonly-{hashed}.min.css"
  out_path = CSS_DIR / filename

  out_path.write_text(minified, encoding="utf-8")
  cleanup_old(CSS_DIR, "rxonly-", ".min.css", filename)

  logging.info("Built %s", filename)
  return filename




def build_js() -> str:
  """Concatenate JS sources in load order, minify, and return the hashed filename."""
  parts = []
  for src in JS_SOURCES:
    parts.append(src.read_text(encoding="utf-8"))

  combined = "\n".join(parts)
  minified = rjsmin.jsmin(combined)

  hashed = content_hash(minified)
  filename = f"rxonly-{hashed}.min.js"
  out_path = JS_DIR / filename

  out_path.write_text(minified, encoding="utf-8")
  cleanup_old(JS_DIR, "rxonly-", ".min.js", filename)

  logging.info("Built %s", filename)
  return filename




def build_map_css() -> str:
  """Minify the vendored map stylesheets into one bundle and return its name.

  Minified here rather than vendored pre-minified, because upstream publishes
  leaflet.css as readable source and that is the form worth checking in — a diff
  against the next version is then something a person can read.

  **`url(images/...)` inside leaflet.css is left exactly as it is.** Three rules
  refer to PNGs that this app never causes to be requested: two belong to the layers
  control, which is not built, and one is the path `L.Icon.Default` reads, which is
  never constructed because every marker here is given an explicit divIcon. Written
  into static/css/ the references resolve to static/css/images/, which does not
  exist — and if a marker ever appears as a broken image, that is this app forgetting
  an icon rather than the bundle being wrong. See static/vendor/README.md.
  """
  combined = "\n".join(src.read_text(encoding="utf-8") for src in MAP_CSS_SOURCES)
  minified = f"{MAP_BANNER}\n{rcssmin.cssmin(combined)}"

  hashed = content_hash(minified)
  filename = f"map-{hashed}.min.css"
  out_path = CSS_DIR / filename

  out_path.write_text(minified, encoding="utf-8")
  cleanup_old(CSS_DIR, "map-", ".min.css", filename)

  logging.info("Built %s", filename)
  return filename




def build_map_js() -> str:
  """Concatenate the vendored map libraries into one bundle and return its name.

  **Not run through rjsmin, unlike everything else this script builds.** Both files
  are already upstream's own minified builds, and a second pass over minified output
  is work whose best case is changing nothing. `.min.js` in the name is still honest:
  the bytes are minified, just not by us.

  One bundle rather than two files because it is fetched by hand, by the loader in
  rxonly.js, the first time a reader opens a map — and on the pi, over a phone
  connection, the round trip costs more than the bytes do.
  """
  parts = [MAP_BANNER]
  parts.extend(src.read_text(encoding="utf-8") for src in MAP_JS_SOURCES)
  combined = "\n".join(parts)

  hashed = content_hash(combined)
  filename = f"map-{hashed}.min.js"
  out_path = JS_DIR / filename

  out_path.write_text(combined, encoding="utf-8")
  cleanup_old(JS_DIR, "map-", ".min.js", filename)

  logging.info("Built %s", filename)
  return filename




def main() -> None:
  # Web tooling, so it reads the web app's environment. It records what it built
  # in a manifest file rather than the archive, so this script needs no database
  # and no write layer — see rxonly/web/assets.py.
  Config.load()

  log_level = logging.DEBUG if Config.get("DEBUG", False) else logging.INFO
  logging.basicConfig(level=log_level, format=LOG_FORMAT)

  write_manifest(build_css(), build_js(), build_map_css(), build_map_js())

  logging.info("Wrote %s", MANIFEST_PATH.name)
  logging.info("Asset build complete")
  logging.info("Restart the web service to pick up the new manifest: sudo systemctl restart rxonly-www")




if __name__ == "__main__":
  main()
