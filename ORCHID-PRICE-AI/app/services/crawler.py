import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from datetime import date
from urllib.parse import parse_qs, quote_plus, unquote, urlparse

import httpx
from bs4 import BeautifulSoup
from pypdf import PdfReader

from app.models import CatalogEntry, CrawlError, CrawlRequest, CrawlResponse, CrawlSource, PriceObservation, PriceAggregationRequest
from app.services.aggregation import build_report

USER_AGENT = "LanCareHub-OrchidPriceAI/0.1 (+public-price-research)"
PRICE_RE = re.compile(
    r"(?P<low>\d[\d.,]*)\s*(?P<low_unit>triệu|trieu|m|nghìn|nghin|ngàn|ngan|k|đồng|dong|đ|₫|vnd)?"
    r"\s*(?:-|–|—|đến|den)\s*"
    r"(?P<high>\d[\d.,]*)\s*(?P<high_unit>triệu|trieu|m|nghìn|nghin|ngàn|ngan|k|đồng|dong|đ|₫|vnd)?",
    re.IGNORECASE,
)
SINGLE_PRICE_RE = re.compile(
    r"(?P<value>\d[\d.,]*)\s*(?P<unit>triệu|trieu|m|nghìn|nghin|ngàn|ngan|k|đồng|dong|đ|₫|vnd)",
    re.IGNORECASE,
)
MATURE_RANGE_RE = re.compile(
    r"(?:nguyên cây|cây trưởng thành)(?:\s+từ)?\s*(?P<low>\d[\d.,]*)\s*(?P<low_unit>triệu|trieu|m|nghìn|nghin|ngàn|ngan|k|đồng|dong|đ|₫|vnd)?"
    r"\s*(?:-|–|—|đến|den)\s*(?P<high>\d[\d.,]*)\s*(?P<high_unit>triệu|trieu|m|nghìn|nghin|ngàn|ngan|k|đồng|dong|đ|₫|vnd)?",
    re.IGNORECASE,
)
DATE_RE = re.compile(r"\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b")
MATURE_WORDS = ("nguyên cây", "cây trưởng thành", "cây lan", "giò lan", "chậu lan", "đồng/cây", "đồng / cây", "k/cây", "k/cay", "/cây", "/cay", "mỗi cây", "bán tại vườn", "cây tại vườn")
REJECT_WORDS = (
    "chậu hoa", "phụ kiện", "tác phẩm", "nhiệt độ", "ánh sáng", "độ c",
)
BLOCKED_DISCOVERY_DOMAINS = ("facebook.com", "fb.com", "youtube.com", "youtu.be", "tiktok.com", "zalo.me")
MIN_MATURE_PRICE_VND = 10_000
ORCHID_WORDS = (
    "lan", "dendrobium", "mokara", "phalaenopsis", "cattleya", "vanda", "oncidium",
    "đai châu", "ngọc điểm", "hồ điệp", "chu đinh", "bò cạp", "phi điệp", "giả hạc",
    "trầm", "long tu", "hạc vỹ", "hạc vĩ", "hoàng thảo", "thủy tiên", "kiều", "ý ngọc",
    "quế lan hương", "quế lan", "tam bảo sắc", "hỏa hoàng", "hải yến", "sóc lào", "sóc ta",
    "hoàng nhạn", "hồng nhạn", "địa lan", "trần mộng", "mặc lan", "lan hài", "cẩm cù"
)


def _clean_text(html: str) -> str:
    soup = BeautifulSoup(html, "lxml")
    for tag in soup(("script", "style", "noscript", "svg")):
        tag.decompose()
    return re.sub(r"\s+", " ", soup.get_text(" ", strip=True))


def _number(raw: str, unit: str | None) -> int:
    normalized = raw.strip().strip(".,").replace(".", "").replace(",", ".")
    value = float(normalized)
    unit = (unit or "").lower()
    if unit in {"triệu", "trieu", "m"}:
        value *= 1_000_000
    elif unit in {"nghìn", "nghin", "ngàn", "ngan", "k"}:
        value *= 1_000
    return round(value)


def _observed_date(html: str, fallback: date) -> date:
    soup = BeautifulSoup(html, "lxml")
    for selector in ("meta[property='article:published_time']", "meta[property='article:modified_time']", "time[datetime]"):
        node = soup.select_one(selector)
        value = node.get("content") or node.get("datetime") if node else None
        if value:
            match = DATE_RE.search(value)
            if match:
                return date(*map(int, match.groups()))
    match = DATE_RE.search(_clean_text(html))
    return date(*map(int, match.groups())) if match else fallback


def _is_mature_context(context: str) -> bool:
    lowered = context.lower()
    if any(word in lowered for word in REJECT_WORDS) or not any(word in lowered for word in ORCHID_WORDS):
        return False
    # Nhiều website bán lan chỉ ghi tên sản phẩm + giá, không ghi nguyên cây.
    # Cho phép lấy mẫu ứng viên ở bước crawler; LLM ở BE sẽ kiểm tra lại ngữ cảnh
    # cây trưởng thành và loại giá cành/bông/cây con trước khi tính bảng cuối.
    return any(word in lowered for word in MATURE_WORDS) or any(word in lowered for word in (
        "giá", "bán", "sản phẩm", "đặt mua", "mua ngay", "add to cart", "vườn lan",
        "cành", "nhánh", "thân", "cây con", "cây giống", "kie", "theo cân", "theo kg", "kg"
    ))


def _price_unit(context: str) -> tuple[str, bool]:
    lowered = context.lower()
    if any(word in lowered for word in ("/kg", "đồng/kg", "đồng / kg", "theo cân", "giá cân", "theo kg", "kilogram", "kg")):
        return "kilogram", False
    if any(word in lowered for word in ("cành", "nhánh", "thân", "/thân", "đồng/thân", "đồng / thân")):
        return "branch", False
    if any(word in lowered for word in ("cây giống", "cây con", "chai mô", "kie", "mầm", "ngồng", "seedling")):
        return "seedling", False
    return "mature_plant", True


def _sentence_context(text: str, start: int, end: int) -> str:
    left = max(text.rfind(".", 0, start), text.rfind("!", 0, start), text.rfind("?", 0, start))
    right_candidates = [point for point in (text.find(".", end), text.find("!", end), text.find("?", end)) if point >= 0]
    right = min(right_candidates) if right_candidates else len(text)
    return text[left + 1:right].strip()


def _bounded_context(text: str, start: int, end: int) -> str:
    context = _sentence_context(text, start, end)
    # Bảng HTML thường bị nối thành một câu rất dài. Không để một dòng khác
    # như "cành cắt" làm loại nhầm toàn bộ các dòng giá cây bên cạnh.
    if len(context) > 260:
        context = text[max(0, start - 100):min(len(text), end + 100)]
    return context


def _has_local_reject_marker(text: str, start: int, end: int) -> bool:
    local = text[max(0, start - 90):min(len(text), end + 90)].lower()
    return any(word in local for word in ("phụ kiện", "phí vận chuyển", "nhiệt độ", "ánh sáng", "độ c", "hướng dẫn"))


def _species_for_context(source, context: str) -> str:
    lowered = context.lower()
    if "dendrobium" in lowered or "dendro" in lowered:
        return "Dendrobium"
    if "mokara" in lowered:
        return "Mokara"
    if "phalaenopsis" in lowered or "hồ điệp" in lowered:
        return "Phalaenopsis"
    return source.default_species or "Phalaenopsis"


def _species_for_match(source, text: str, start: int, end: int) -> str:
    before = text[max(0, start - 160):start].lower()
    candidates = []
    for word, species in (("dendrobium", "Dendrobium"), ("dendro", "Dendrobium"), ("mokara", "Mokara"), ("phalaenopsis", "Phalaenopsis"), ("hồ điệp", "Phalaenopsis")):
        position = before.rfind(word)
        if position >= 0:
            candidates.append((position, species))
    if candidates:
        return max(candidates, key=lambda item: item[0])[1]
    return _species_for_context(source, text[end:min(len(text), end + 80)])


def _fold(value: str) -> str:
    import unicodedata
    value = value.lower().replace("đ", "d")
    return "".join(char for char in unicodedata.normalize("NFKD", value) if not unicodedata.combining(char))


def _catalog_match(source, text: str, start: int, end: int, catalog: list[CatalogEntry]) -> str | None:
    if not catalog:
        return _species_for_match(source, text, start, end)
    before = _fold(text[max(0, start - 160):start])
    after = _fold(text[end:min(len(text), end + 80)])
    matches: list[tuple[int, int, CatalogEntry]] = []
    for entry in catalog:
        aliases = [entry.species, entry.vietnamese_name, *entry.aliases]
        for alias in aliases:
            folded = _fold(alias).strip()
            if len(folded) < 4:
                continue
            position = before.rfind(folded)
            if position >= 0:
                matches.append((2, position, entry))
            elif folded.startswith("lan ") and len(folded) > 7:
                position = before.rfind(folded[4:])
                if position >= 0:
                    matches.append((2, position, entry))
            elif folded in after:
                matches.append((1, -after.find(folded), entry))
    if not matches:
        # Dedicated source pages may put the species in the title/header and
        # the price in a separate block. Only trust an explicitly configured
        # default species for that source; never fall back to a global species.
        if source.default_species:
            folded_default = _fold(source.default_species)
            for entry in catalog:
                if folded_default in {_fold(entry.species), _fold(entry.vietnamese_name), *(_fold(alias) for alias in entry.aliases)}:
                    return entry.vietnamese_name or entry.species
        return None
    entry = max(matches, key=lambda item: (item[0], item[1]))[2]
    return entry.vietnamese_name or entry.species


def _extract_observations(source, html: str, as_of: date, catalog: list[CatalogEntry]) -> list[PriceObservation]:
    text = _clean_text(html)
    observed_date = _observed_date(html, as_of)
    rows: list[PriceObservation] = []
    seen: set[tuple[int, int]] = set()

    for match in MATURE_RANGE_RE.finditer(text):
        if _has_local_reject_marker(text, match.start(), match.end()):
            continue
        low = _number(match.group("low"), match.group("low_unit") or match.group("high_unit"))
        high = _number(match.group("high"), match.group("high_unit") or match.group("low_unit"))
        context = _bounded_context(text, match.start(), match.end())
        if not any(word in context.lower() for word in ORCHID_WORDS):
            context = text[max(0, match.start() - 180):min(len(text), match.end() + 180)]
        if low < MIN_MATURE_PRICE_VND or high < MIN_MATURE_PRICE_VND or high < low or (low, high) in seen or (not match.group("low_unit") and not match.group("high_unit") and low < 1000) or not _is_mature_context(context):
            continue
        seen.add((low, high))
        catalog_match = _catalog_match(source, text, match.start(), match.end(), catalog)
        if not catalog_match:
            continue
        unit, mature = _price_unit(context)
        rows.append(PriceObservation(
            species=catalog_match,
            price_vnd=round((low + high) / 2),
            observed_date=observed_date,
            source_name=source.name,
            source_url=source.url,
            source_type=source.source_type,
            unit=unit,
            mature_plant_confirmed=mature,
            note=f"Đơn vị {unit}; khoảng giá được trích xuất: {low:,}–{high:,} VND; ngữ cảnh: {context[:240]}",
        ))

    for match in PRICE_RE.finditer(text):
        if _has_local_reject_marker(text, match.start(), match.end()):
            continue
        start = max(0, match.start() - 180)
        end = min(len(text), match.end() + 180)
        context = _bounded_context(text, match.start(), match.end())
        if not context:
            context = text[start:end]
        local_after = text[match.end():match.end() + 60].lower()
        stem_marker = local_after.find("nguyên cây")
        low = _number(match.group("low"), match.group("low_unit") or match.group("high_unit"))
        high = _number(match.group("high"), match.group("high_unit") or match.group("low_unit"))
        if low < MIN_MATURE_PRICE_VND or high < MIN_MATURE_PRICE_VND or high < low or (low, high) in seen or (not match.group("low_unit") and not match.group("high_unit") and low < 1000):
            continue
        if not _is_mature_context(context):
            continue
        seen.add((low, high))
        catalog_match = _catalog_match(source, text, match.start(), match.end(), catalog)
        if not catalog_match:
            continue
        unit, mature = _price_unit(context)
        rows.append(PriceObservation(
            species=catalog_match,
            price_vnd=round((low + high) / 2),
            observed_date=observed_date,
            source_name=source.name,
            source_url=source.url,
            source_type=source.source_type,
            unit=unit,
            mature_plant_confirmed=mature,
            note=f"Đơn vị {unit}; khoảng giá được trích xuất: {low:,}–{high:,} VND; ngữ cảnh: {context[:240]}",
        ))

    if rows:
        return rows

    for match in SINGLE_PRICE_RE.finditer(text):
        if _has_local_reject_marker(text, match.start(), match.end()):
            continue
        start = max(0, match.start() - 180)
        end = min(len(text), match.end() + 180)
        context = _bounded_context(text, match.start(), match.end())
        if not context:
            context = text[start:end]
        local_after = text[match.end():match.end() + 60].lower()
        stem_marker = local_after.find("nguyên cây")
        if not _is_mature_context(context):
            continue
        price = _number(match.group("value"), match.group("unit"))
        if price >= MIN_MATURE_PRICE_VND and price < 1_000_000_000 and (price, price) not in seen:
            seen.add((price, price))
            catalog_match = _catalog_match(source, text, match.start(), match.end(), catalog)
            if not catalog_match:
                continue
            unit, mature = _price_unit(context)
            rows.append(PriceObservation(
                species=catalog_match,
                price_vnd=price,
                observed_date=observed_date,
                source_name=source.name,
                source_url=source.url,
                source_type=source.source_type,
                unit=unit,
                mature_plant_confirmed=mature,
                note=f"Đơn vị {unit}; giá đơn được trích xuất; ngữ cảnh: {context[:240]}",
            ))
    return rows


def _unwrap_search_url(href: str) -> str | None:
    if href.startswith("//"):
        href = "https:" + href
    parsed = urlparse(href)
    query = parse_qs(parsed.query)
    if "uddg" in query:
        href = unquote(query["uddg"][0])
    parsed = urlparse(href)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    host = parsed.netloc.lower().split(":", 1)[0]
    if any(host == domain or host.endswith("." + domain) for domain in BLOCKED_DISCOVERY_DOMAINS):
        return None
    return href


def _discover_one_entry(entry: CatalogEntry, limit_per_species: int) -> list[CrawlSource]:
    if not entry.is_orchid or limit_per_species <= 0:
        return []
    search_name = entry.vietnamese_name or entry.species
    query = f'"{search_name}" giá lan cây trưởng thành OR giò lan'
    try:
        with httpx.Client(headers={"User-Agent": USER_AGENT}, follow_redirects=True) as client:
            search_url = f"https://html.duckduckgo.com/html/?q={quote_plus(query)}"
            response = client.get(search_url, timeout=8.0)
            response.raise_for_status()
            result_links = []
            soup = BeautifulSoup(response.text, "lxml")
            result_links.extend((link.get_text(" ", strip=True), link.get("href", "")) for link in soup.select("a.result__a"))
            if not result_links:
                reader = client.get(f"https://r.jina.ai/http://html.duckduckgo.com/html/?q={quote_plus(query)}", timeout=15.0)
                reader.raise_for_status()
                result_links.extend(re.findall(r"## \[([^\]]+)\]\((https?://[^)]+)\)", reader.text))
            found: list[CrawlSource] = []
            for title, href in result_links:
                url = _unwrap_search_url(href)
                if not url:
                    continue
                found.append(CrawlSource(
                    name=f"Tự tìm: {(title or search_name)[:100]}",
                    url=url,
                    source_type="discovered",
                    price_scope=f"Nguồn tự tìm cho {search_name}",
                    default_species=entry.species,
                ))
                if len(found) >= limit_per_species:
                    break
            return found
    except Exception:
        return []


def _discover_sources(client: httpx.Client, catalog: list[CatalogEntry], existing_urls: set[str], limit_per_species: int) -> list[CrawlSource]:
    discovered: list[CrawlSource] = []
    seen = set(existing_urls)
    entries = [entry for entry in catalog if entry.is_orchid]
    with ThreadPoolExecutor(max_workers=8) as executor:
        futures = [executor.submit(_discover_one_entry, entry, limit_per_species) for entry in entries]
        for future in as_completed(futures):
            for source in future.result():
                if str(source.url) in seen:
                    continue
                seen.add(str(source.url))
                discovered.append(source)
    return discovered


def _crawl_one_source(source: CrawlSource, headers: dict[str, str], as_of: date, catalog: list[CatalogEntry]) -> tuple[CrawlSource, list[PriceObservation], CrawlError | None]:
    try:
        with httpx.Client(headers=headers, follow_redirects=True, timeout=15.0) as client:
            response = client.get(str(source.url))
            response.raise_for_status()
            if "application/pdf" in response.headers.get("content-type", "").lower() or str(source.url).lower().endswith(".pdf"):
                document_text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
            else:
                document_text = response.text
        return source, _extract_observations(source, document_text, as_of, catalog), None
    except Exception as exc:
        return source, [], CrawlError(source_name=source.name, source_url=source.url, error=f"{type(exc).__name__}: {exc}")


def crawl_sources(request: CrawlRequest) -> CrawlResponse:
    observations: list[PriceObservation] = []
    errors: list[CrawlError] = []
    fetched_sources = 0
    headers = {"User-Agent": USER_AGENT, "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8"}
    discovered_sources: list[CrawlSource] = []
    with httpx.Client(headers=headers, follow_redirects=True, timeout=25.0) as client:
        sources_to_crawl = list(request.sources)
        if request.discover_sources and request.discovery_limit_per_species:
            discovered_sources = _discover_sources(client, request.catalog, {str(source.url) for source in request.sources}, request.discovery_limit_per_species)
            sources_to_crawl.extend(discovered_sources)
        max_workers = min(8, max(1, len(sources_to_crawl)))
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = [executor.submit(_crawl_one_source, source, headers, request.as_of, request.catalog) for source in sources_to_crawl]
            for future in as_completed(futures):
                source, source_observations, source_error = future.result()
                if source_error:
                    errors.append(source_error)
                else:
                    fetched_sources += 1
                    observations.extend(source_observations)

    report = build_report(PriceAggregationRequest(as_of=request.as_of, observations=observations), generated_at=request.as_of)
    return CrawlResponse(report=report, fetched_sources=fetched_sources, extracted_count=len(observations), errors=errors, discovered_sources=discovered_sources)
