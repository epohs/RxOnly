from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any


# Settings are grouped by which process owns them. This project presents the
# archive and never writes it, so it carries only what a reader needs: anything
# describing how the archive is collected belongs to mesh-collector, and a
# setting absent from this surface cannot be set here from any source.
#
# What the collector keeps — retention limits, tracked channels, whether direct
# messages are archived at all — is read from the meta table at runtime, not
# configured here. See mesh-collector's schema.sql for the published keys.

# Needed by anything that opens the archive.
#
# DB_PATH has no default, and that is the honest answer rather than a missing one.
# mesh-collector writes the archive inside its own checkout, so the file this
# project reads lives in a directory belonging to a different project, on a path
# only this install knows. Before the split "data/db.sqlite" was right because
# this repo created that database itself; now anything sitting there would be a
# stale copy while the collector wrote elsewhere. Unset, startup says "tell me
# where it is" and stops.
SHARED_CONFIG = {
  "DEBUG": False,                     # Enable verbose logging and disable css/js minification
  "DB_PATH": "",                      # Absolute path to mesh-collector's SqLite archive
}

# Presenting the archive. Owned by the web app; mesh-console will own its own.
#
# LIST_UNNAMED_NODES is deliberately not SERVE_UNNAMED_NODES. It gates *discovery*
# — the node list, the counts beside it, and search — and never *resolution*: a
# node fetched by the id it is addressed by still answers, whatever this says. A
# SERVE_ name would claim otherwise, and the detail endpoint 404ing is precisely
# what must not happen, since a message from a node the mesh has never named still
# links to that node's page. Off by default because a nameless node is usually a
# beacon or a tracker rather than something a reader was looking for.
#
# ALLOW_CLOUDFLARE_BEACON and SERVE_MAP are the two settings on this surface that
# loosen a security header rather than choosing what to show, so they state their
# trades here rather than at the places they are read.
#
# A site proxied through Cloudflare with Web Analytics enabled has
# `<script src="https://static.cloudflareinsights.com/beacon.min.js">` injected
# into its HTML at the edge — after this app has produced the response, and after
# it set a `script-src 'self'` that refuses exactly that. Which is the directive
# working, not failing: a proxy putting script into a page is the shape of thing
# it exists to refuse. The visible consequence is that the analytics collect
# nothing at all.
#
# On says "that particular injection is mine, and expected". It widens the one
# directive in the policy that actually contains an XSS, to one origin, named in
# full. Off is the default because this policy's whole claim is that the app loads
# nothing it does not serve itself, and that claim should hold for anybody who has
# not decided otherwise for their own install. Turning the injection off in the
# Cloudflare dashboard instead is the other honest answer and costs a directive
# nothing — prefer it if the numbers are not being read.
# SERVE_MAP concedes the image half of the same directive, and concedes it by
# default. Leaflet and its clustering plugin are served from this app's own static
# directory like everything else, but map tiles cannot be: they are a few hundred
# thousand images of the world, fetched from tile.openstreetmap.org by the reader's
# browser as it pans. So a map *is* that concession, and there is no version of one
# that is not.
#
# On by default where the beacon is off, because these two are not the same kind of
# thing. The beacon is an injection by a proxy, serving somebody other than the
# reader, and it collects whether or not anyone wanted it to. Tiles are fetched
# because a reader opened a map, they are what the reader asked for, and they stop
# when the map is closed. Off is still a real answer and a supported one: it leaves
# an install whose policy names no third-party origin at all, and costs it the map
# icon, both map routes and the endpoint behind them.
WEB_CONFIG = {
  "SERVE_DIRECT_MESSAGES": False,     # Should the web app expose archived direct messages
  "LIST_UNNAMED_NODES": False,        # Should nodes with no name appear in node lists
  "SERVE_MAP": True,                  # Should the web app draw nodes on a tiled map
  "ALLOW_CLOUDFLARE_BEACON": False,   # Permit Cloudflare's injected analytics script in CSP
}

WEB_SETTINGS = {**SHARED_CONFIG, **WEB_CONFIG}

CONFIG_FILE_PATH = Path(__file__).parent / "config.json"
SAMPLE_CONFIG_FILE_PATH = Path(__file__).parent / "config-sample.json"

# Environment variable names are prefixed per process, so co-hosted processes
# don't share one namespace: the web app reads RXONLY_DB_PATH, the collector
# reads MESH_COLLECTOR_DB_PATH. Keys in config.json stay unprefixed.
DEFAULT_ENV_PREFIX = "RXONLY_"




class Config:
  """
  Central configuration loader.
  Priority: environment variables > config.json > defaults.
  """

  values: dict[str, Any] = {}
  env_prefix: str = DEFAULT_ENV_PREFIX
  _loaded: bool = False




  @classmethod
  def load(
    cls,
    env_prefix: str = DEFAULT_ENV_PREFIX,
    settings: dict[str, Any] = WEB_SETTINGS,
  ) -> None:
    """Load configuration values. Only runs once.

    A setting exported or written for a co-hosted process — the collector's
    SERIAL_PORT, say — can neither be read by nor reconfigure this one. Keys
    outside the surface are ignored, wherever they came from.
    """
    if cls._loaded:
      return

    cls.env_prefix = env_prefix
    cls.values = settings.copy()

    if CONFIG_FILE_PATH.exists():
      try:
        with open(CONFIG_FILE_PATH, "r", encoding="utf-8") as f:
          file_config = json.load(f)
        for key, value in file_config.items():
          if key not in settings:
            continue
          if not cls._matches_default_type(value, settings[key]):
            # Keeping the default fails closed; coercing would let the *string*
            # "false" turn SERVE_DIRECT_MESSAGES on, because any non-empty
            # string is truthy.
            print(
              f"Warning: config.json {key}={value!r} is not a "
              f"{type(settings[key]).__name__}; keeping the default {settings[key]!r}"
            )
            continue
          cls.values[key] = value
      except Exception as e:
        print(f"Warning: Failed to read {CONFIG_FILE_PATH}: {e}")

    for key, default_val in settings.items():
      env_key = f"{cls.env_prefix}{key}"
      env_val = os.getenv(env_key)
      if env_val is not None:
        try:
          cls.values[key] = cls._cast_env_value(env_val, default_val)
        except Exception:
          print(f"Warning: Could not cast environment variable {env_key}='{env_val}'")

    cls._loaded = True




  @classmethod
  def get(cls, key: str, default: Any = None) -> Any:
    """Retrieve a config value by key."""
    if not cls._loaded:
      cls.load()
    return cls.values.get(key, default)




  @staticmethod
  def _matches_default_type(value: Any, default_val: Any) -> bool:
    """Whether a config.json value has the type its default establishes.

    None passes: JSON null means "explicitly unset", and a None value fails
    closed wherever it is read. bool is checked before int because it is a
    subclass of it, in both directions: True is not a count, and 1 is not an
    authorization.
    """
    if value is None:
      return True
    if isinstance(default_val, bool):
      return isinstance(value, bool)
    if isinstance(default_val, int):
      return isinstance(value, int) and not isinstance(value, bool)
    if isinstance(default_val, float):
      return isinstance(value, (int, float)) and not isinstance(value, bool)
    if isinstance(default_val, list):
      # Integer lists: every element an int, and not a bool pretending.
      return isinstance(value, list) and all(
        isinstance(item, int) and not isinstance(item, bool) for item in value
      )
    if isinstance(default_val, str):
      return isinstance(value, str)
    return True




  @staticmethod
  def _cast_env_value(env_val: str, default_val: Any) -> Any:
    """Cast environment variable string to the type of default_val."""
    if isinstance(default_val, bool):
      return env_val.lower() in ("true", "1", "yes")
    if isinstance(default_val, int):
      return int(env_val)
    if isinstance(default_val, float):
      return float(env_val)
    if isinstance(default_val, list):
      # Integer lists arrive comma-separated: "0,2,3"
      return [int(part) for part in env_val.split(",") if part.strip()]
    return env_val
