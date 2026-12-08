from collections import defaultdict
from datetime import date, timedelta

from app.models import (
    PriceAggregationRequest,
    PriceObservation,
    PriceReport,
    PriceSummary,
)

WINDOW_DAYS = 183
REFERENCE_METHOD = "(latest + ((lowest + highest) / 2)) / 2"


def _confidence(observation_count: int, source_count: int) -> str:
    if observation_count >= 5 and source_count >= 3:
        return "high"
    if observation_count >= 3 and source_count >= 2:
        return "medium"
    return "low"


def build_report(request: PriceAggregationRequest, generated_at: date) -> PriceReport:
    window_start = request.as_of - timedelta(days=WINDOW_DAYS)
    included: list[PriceObservation] = []
    excluded: list[PriceObservation] = []

    for observation in request.observations:
        valid = (
            observation.unit.value == "mature_plant"
            and observation.mature_plant_confirmed
            and window_start <= observation.observed_date <= request.as_of
        )
        (included if valid else excluded).append(observation)

    groups: dict[str, list[PriceObservation]] = defaultdict(list)
    for observation in included:
        groups[observation.species].append(observation)

    summaries: list[PriceSummary] = []
    for species, values in sorted(groups.items()):
        latest = max(values, key=lambda item: item.observed_date)
        lowest = min(item.price_vnd for item in values)
        highest = max(item.price_vnd for item in values)
        average_low_high = (lowest + highest) / 2
        reference = round((latest.price_vnd + average_low_high) / 2)
        sources = {str(item.source_url) for item in values}
        summaries.append(
            PriceSummary(
                species=species,
                unit=latest.unit,
                observation_count=len(values),
                source_count=len(sources),
                latest_price_vnd=latest.price_vnd,
                lowest_price_vnd=lowest,
                highest_price_vnd=highest,
                reference_price_vnd=reference,
                confidence=_confidence(len(values), len(sources)),
                latest_observed_date=latest.observed_date,
            )
        )

    return PriceReport(
        generated_at=generated_at,
        window_start=window_start,
        window_end=request.as_of,
        method=REFERENCE_METHOD,
        summaries=summaries,
        observations=included,
        excluded_observations=excluded,
    )
