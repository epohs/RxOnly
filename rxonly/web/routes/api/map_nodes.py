import time

from typing import Any

from flask import Response

from rxonly.config import Config
from rxonly.web.routes.api import api_bp, json_response
from rxonly.web.db import get_db_connection, node_where


# "Heard recently enough that it is probably still out there", and the one place
# it is decided.
#
# Three hours is a judgement about this mesh, not a fact about Meshtastic. A node
# announces itself on its own schedule and the gap between announcements is long,
# so a tighter window would report half a working mesh as gone. A constant rather
# than a setting because nothing has asked for a second answer yet, and it travels
# in the payload so that the filter and the label the filter carries are reading
# the same number.
ONLINE_WINDOW_SECONDS = 3 * 60 * 60


# Nothing selected below moves REQUIRED_SCHEMA in web/db.py. `hops_away` arrived in
# 0.9.0 and is the newest column here; the floor is already 0.10.0 for the message
# routes' `emoji`. No telemetry is selected at all — a marker draws a name, and the
# six 0.8.0 columns are what the detail pane fetches when a reader opens one.


@api_bp.route("/map/nodes", methods=["GET"])
def get_map_nodes() -> Response:
  """Every node the map can actually draw, in one snapshot.

  Its own endpoint rather than a parameter on /api/nodes, because it answers a
  different question. That one pages a list and carries the telemetry a detail
  pane reads; this one asks what can be plotted, and on the live archive the
  answer is 173 rows out of 406. Serving it through /api/nodes at its maximum
  limit would be 164,609 bytes to draw 38,612 bytes of markers, the difference
  being telemetry no marker shows and 233 nodes with nowhere to put them.

  The map is opened, read and left; it does not poll. So this is a snapshot with
  no pagination and no cursor, and everything the client needs in order to filter
  it is already inside it.
  """

  # Off means this install has no map, not that this mesh has no positions.
  #
  # The direct-message routes answer their own switch with an empty 200, and this
  # deliberately does not copy them: an empty list is a *true* answer to "which
  # direct messages do you serve", while an empty node list would be a false
  # answer to "which nodes have a position". Nothing in the app asks anyway — the
  # header icon and the routes that fetch this are absent when the switch is off,
  # so the only caller who can reach this line is a person with curl, and 404 is
  # what they are owed.
  if not Config.get("SERVE_MAP", True):
    return json_response({"error": "Map not enabled"}, status=404)

  conn = get_db_connection()
  try:
    cur = conn.cursor()

    # node_where, so the map holds the same population as every other discovery
    # surface. LIST_UNNAMED_NODES already hides a nameless node from the list, the
    # counts beside it and search; a map that plotted it regardless would be the
    # single place in this app where that setting does not hold.
    #
    # Both coordinates are tested rather than one. A row carrying a latitude and
    # no longitude cannot be placed, and would reach the client as a marker at an
    # undefined point rather than as an absence. The archive holds no such row
    # today — which is the reason to spend a clause on it now, while it is one
    # clause, and not after a firmware writes one.
    where: str = node_where("latitude IS NOT NULL", "longitude IS NOT NULL")

    cur.execute(
      f"""
      SELECT node_id, short_name, long_name, hardware, role,
             first_seen, last_seen, hops_away,
             latitude, longitude
      FROM nodes
      {where}
      ORDER BY last_seen DESC
      """
    )

    rows: list[dict[str, Any]] = [dict(row) for row in cur.fetchall()]
  finally:
    conn.close()

  # Online is decided here, and each half of "here" is its own reason.
  #
  # **Not in the browser**, because the comparison needs a clock and the visitor's
  # is the one clock in this system that nobody administers. A phone an hour fast
  # would move every node on the map into the offline half, silently and only for
  # that reader. The pi's clock is the same one the archive was written against.
  #
  # **Not in SQL**, because `last_seen >= ?` against a NULL `last_seen` evaluates
  # to NULL, and NULL travels to the client as `null`: a third state where the
  # filter wants two. That tri-state hole has already cost this project rows once.
  # `is not None` closes it, and never-heard is offline.
  #
  # A node whose own clock ran ahead reports a `last_seen` in the future, and the
  # subtraction goes negative and calls it online. That is intended and is the
  # honest reading: this column is the device's `lastHeard`, the collector only
  # ever moves it forward, and a mesh with no time source is a thing this window
  # inherits rather than one it can correct.
  now: int = int(time.time())

  for row in rows:
    last_seen: Any = row["last_seen"]
    row["online"] = (
      last_seen is not None and now - last_seen <= ONLINE_WINDOW_SECONDS
    )

  payload: dict[str, Any] = {
    "meta": {
      "total": len(rows),
      "online_window_seconds": ONLINE_WINDOW_SECONDS,
    },
    "nodes": rows,
  }

  return json_response(payload)
