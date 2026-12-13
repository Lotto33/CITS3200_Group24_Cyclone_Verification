from app.build_gml_dataset import season_for_forecast_time


def test_season_for_forecast_time_uses_july_to_june_seasons():
    assert season_for_forecast_time("2024-07-01T00:00:00Z") == "2024-25"
    assert season_for_forecast_time("2025-06-30T23:59:00Z") == "2024-25"
    assert season_for_forecast_time("2025-07-01T00:00:00+00:00") == "2025-26"


def test_season_for_forecast_time_ignores_missing_or_invalid_values():
    assert season_for_forecast_time(None) is None
    assert season_for_forecast_time("not-a-timestamp") is None
