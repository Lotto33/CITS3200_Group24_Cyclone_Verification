"""Export browser-side verification inputs for the GitHub Pages demo.

The export contains the forecast-to-town and best-track-to-town distance
tables. The browser applies season, state, base-time, lead-window, and forecast
filters and generates Tables C/D and the contingency metrics without an API.
"""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

import pandas as pd
from sqlalchemy import select

from app.core.config import PROJECT_ROOT
from app.db.session import SessionLocal
from app.gen_cont_tables import (
    derive_season,
    generate_all_tables_for_disturbance,
)
from app.models.disturbance import Disturbance
from app.models.enums import TrackDataset
from app.services.loaders.interpolation import latest_run_id
from app.services.loaders.verification import (
    _db_forecasts,
    _db_locations,
    _db_tracks,
)

DEFAULT_SEASONS = ("2024-25", "2025-26")


def _json_value(value: object) -> object:
    if value is None or pd.isna(value):
        return None
    if isinstance(value, (pd.Timestamp, datetime)):
        timestamp = pd.Timestamp(value)
        if timestamp.tzinfo is None:
            timestamp = timestamp.tz_localize(UTC)
        return timestamp.tz_convert(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    if hasattr(value, "item"):
        return value.item()
    return value


def _rows(frame: pd.DataFrame, state_by_name: dict[str, str]) -> list[dict]:
    records = []
    for row in frame.to_dict(orient="records"):
        record = {key: _json_value(value) for key, value in row.items()}
        record["State"] = state_by_name[record["Location"]]
        records.append(record)
    return records


def export_static_demo(seasons: list[str], output_path: Path) -> int:
    selected_seasons = set(seasons)
    with SessionLocal() as session:
        run_id = latest_run_id(session, dataset=TrackDataset.BOM_BEST_TRACK)
        if run_id is None:
            raise RuntimeError(
                "No BOM best-track interpolation run is available; run "
                "`python -m app.cli interpolate` first."
            )

        locations = _db_locations(session)
        if locations.empty:
            raise RuntimeError("No database towns are available.")
        name_states = locations.groupby("name")["state"].unique()
        ambiguous = sorted(name for name, states in name_states.items() if len(states) != 1)
        if ambiguous:
            raise RuntimeError(
                "Static verification requires unique town names for state "
                f"mapping; ambiguous names: {', '.join(ambiguous)}"
            )
        state_by_name = {
            str(name): str(states[0]) for name, states in name_states.items()
        }
        forecasts_by_pk = _db_forecasts(session)
        tracks_by_pk = _db_tracks(session, run_id)
        disturbances = session.execute(
            select(Disturbance).order_by(Disturbance.disturbance_id)
        ).scalars()

        entries = []
        for disturbance in disturbances:
            forecasts = forecasts_by_pk.get(disturbance.id, {})
            seasonal_forecasts = {
                time: features
                for time, features in forecasts.items()
                if derive_season(time) in selected_seasons
            }
            if not seasonal_forecasts:
                continue

            track = tracks_by_pk.get(disturbance.id)
            if track is None:
                if disturbance.has_best_track or disturbance.observation_count:
                    raise RuntimeError(
                        f"{disturbance.disturbance_id}: best-track observations "
                        f"exist but interpolation run {run_id} has no points."
                    )
                track = pd.DataFrame(columns=["LAT", "LON"])

            outputs = generate_all_tables_for_disturbance(
                disturbance.disturbance_id,
                locations=locations,
                forecasts=seasonal_forecasts,
                track=track,
                base_time_hours=None,
            )
            table_a = outputs["table_a"]
            table_b = outputs["table_b"]
            assert isinstance(table_a, pd.DataFrame)
            assert isinstance(table_b, pd.DataFrame)
            if table_a.empty:
                continue

            seasons_for_entry = sorted(
                {derive_season(time) for time in seasonal_forecasts}
            )
            entries.append(
                {
                    "disturbance_id": disturbance.disturbance_id,
                    "name": disturbance.name,
                    "season": seasons_for_entry[0],
                    "seasons": seasons_for_entry,
                    "has_best_track": bool(
                        disturbance.has_best_track or disturbance.observation_count
                    ),
                    "table_a": _rows(table_a, state_by_name),
                    "table_b": _rows(table_b, state_by_name),
                }
            )

    if not entries:
        raise RuntimeError(
            f"No watch/warning forecast rows found for seasons {', '.join(seasons)}."
        )

    payload = {
        "schema_version": 1,
        "generated_at": datetime.now(UTC).isoformat(),
        "seasons": sorted(selected_seasons),
        "states": sorted(set(state_by_name.values())),
        "disturbances": entries,
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    size_mb = output_path.stat().st_size / (1024 * 1024)
    print(
        f"Wrote {len(entries)} disturbance(s) for {', '.join(sorted(selected_seasons))} "
        f"to {output_path} ({size_mb:.1f} MiB)."
    )
    return len(entries)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Export static JSON inputs for the browser-side Pages demo."
    )
    parser.add_argument(
        "--seasons",
        nargs="+",
        default=list(DEFAULT_SEASONS),
        help="Cyclone seasons to export (default: 2024-25 2025-26)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=PROJECT_ROOT / "frontend" / "demo-data" / "verification.json",
        help="Output JSON path",
    )
    args = parser.parse_args()
    export_static_demo(args.seasons, args.output)


if __name__ == "__main__":
    main()
