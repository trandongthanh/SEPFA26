from datetime import date
from threading import Lock
from uuid import uuid4
from fastapi import BackgroundTasks, HTTPException
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.responses import JSONResponse

from app.models import CrawlJobStartResponse, CrawlJobStatusResponse, CrawlRequest, CrawlResponse, HealthResponse, PriceAggregationRequest, PriceReport
from app.services.aggregation import build_report
from app.services.crawler import crawl_sources

app = FastAPI(
    title="LanCare Hub Orchid Price AI",
    version="0.1.0",
    description="Draft price statistics for mature orchids from public Vietnamese sources.",
)

DEMO_FILE = Path(__file__).parent.parent / "demo" / "index.html"
CATALOG_FILE = Path(__file__).parent.parent / "catalog" / "orchid_catalog.json"
PRICE_SOURCES_FILE = Path(__file__).parent.parent / "sources" / "orchid_price_sources.json"
_crawl_jobs: dict[str, dict] = {}
_crawl_jobs_lock = Lock()


def _run_crawl_job(job_id: str, request: CrawlRequest) -> None:
    with _crawl_jobs_lock:
        _crawl_jobs[job_id] = {"status": "running"}
    try:
        result = crawl_sources(request)
        with _crawl_jobs_lock:
            _crawl_jobs[job_id] = {"status": "completed", "result": result}
    except Exception as exc:
        with _crawl_jobs_lock:
            _crawl_jobs[job_id] = {"status": "failed", "error": f"{type(exc).__name__}: {exc}"}


@app.get("/", response_model=HealthResponse)
def root() -> HealthResponse:
    return HealthResponse(status="healthy", service="orchid-price-ai", version="0.1.0")


@app.get("/demo", include_in_schema=False)
def demo() -> FileResponse:
    return FileResponse(DEMO_FILE)


@app.get("/catalog/orchids", include_in_schema=False)
def orchid_catalog() -> JSONResponse:
    return JSONResponse(content=__import__("json").loads(CATALOG_FILE.read_text(encoding="utf-8")))


@app.get("/sources/orchid-price", include_in_schema=False)
def orchid_price_sources() -> JSONResponse:
    return JSONResponse(content=__import__("json").loads(PRICE_SOURCES_FILE.read_text(encoding="utf-8")))


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="healthy", service="orchid-price-ai", version="0.1.0")


@app.post("/api/v1/reports/draft", response_model=PriceReport)
def create_draft(request: PriceAggregationRequest) -> PriceReport:
    """Build a deterministic draft from supplied observations.

    Web discovery and source adapters will be added separately. Keeping this
    endpoint observation-driven makes the first version auditable and testable.
    """
    return build_report(request, generated_at=date.today())


@app.post("/api/v1/crawl/draft", response_model=CrawlResponse)
def crawl_draft(request: CrawlRequest) -> CrawlResponse:
    """Fetch enabled public sources and create a draft from extracted mature-plant prices."""
    return crawl_sources(request)


@app.post("/api/v1/crawl/jobs", response_model=CrawlJobStartResponse, status_code=202)
def start_crawl_job(request: CrawlRequest, background_tasks: BackgroundTasks) -> CrawlJobStartResponse:
    job_id = str(uuid4())
    with _crawl_jobs_lock:
        _crawl_jobs[job_id] = {"status": "queued"}
    background_tasks.add_task(_run_crawl_job, job_id, request)
    return CrawlJobStartResponse(job_id=job_id, status="queued")


@app.get("/api/v1/crawl/jobs/{job_id}", response_model=CrawlJobStatusResponse)
def get_crawl_job(job_id: str) -> CrawlJobStatusResponse:
    with _crawl_jobs_lock:
        job = _crawl_jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="CRAWL_JOB_NOT_FOUND")
    return CrawlJobStatusResponse(job_id=job_id, **job)
