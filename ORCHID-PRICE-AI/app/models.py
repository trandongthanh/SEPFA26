from datetime import date
from enum import StrEnum

from pydantic import BaseModel, Field, HttpUrl, field_validator


class PriceUnit(StrEnum):
    MATURE_PLANT = "mature_plant"
    BRANCH = "branch"
    SEEDLING = "seedling"
    KILOGRAM = "kilogram"


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str


class PriceObservation(BaseModel):
    species: str = Field(min_length=1, description="Tên loài lan")
    price_vnd: int = Field(gt=0)
    unit: PriceUnit = PriceUnit.MATURE_PLANT
    observed_date: date
    source_name: str = Field(min_length=1)
    source_url: HttpUrl
    source_type: str = Field(description="website hoặc news")
    mature_plant_confirmed: bool = True
    note: str | None = None

    @field_validator("species", "source_name")
    @classmethod
    def strip_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("must not be blank")
        return value


class PriceAggregationRequest(BaseModel):
    as_of: date
    observations: list[PriceObservation] = Field(default_factory=list)


class CrawlSource(BaseModel):
    name: str = Field(min_length=1)
    url: HttpUrl
    source_type: str = "website"
    price_scope: str = ""
    default_species: str | None = None


class CatalogEntry(BaseModel):
    species: str = Field(min_length=1)
    vietnamese_name: str = ""
    aliases: list[str] = Field(default_factory=list)
    is_orchid: bool = True


class CrawlRequest(BaseModel):
    as_of: date
    sources: list[CrawlSource] = Field(default_factory=list)
    catalog: list[CatalogEntry] = Field(default_factory=list)
    discover_sources: bool = True
    discovery_limit_per_species: int = Field(default=2, ge=0, le=3)


class PriceSummary(BaseModel):
    species: str
    unit: PriceUnit
    observation_count: int
    source_count: int
    latest_price_vnd: int
    lowest_price_vnd: int
    highest_price_vnd: int
    reference_price_vnd: int
    confidence: str
    latest_observed_date: date


class PriceReport(BaseModel):
    generated_at: date
    window_start: date
    window_end: date
    method: str
    summaries: list[PriceSummary]
    observations: list[PriceObservation]
    excluded_observations: list[PriceObservation] = Field(default_factory=list)


class CrawlError(BaseModel):
    source_name: str
    source_url: HttpUrl
    error: str


class CrawlResponse(BaseModel):
    report: PriceReport
    fetched_sources: int
    extracted_count: int
    errors: list[CrawlError] = Field(default_factory=list)
    discovered_sources: list[CrawlSource] = Field(default_factory=list)


class CrawlJobStartResponse(BaseModel):
    job_id: str
    status: str


class CrawlJobStatusResponse(BaseModel):
    job_id: str
    status: str
    result: CrawlResponse | None = None
    error: str | None = None
