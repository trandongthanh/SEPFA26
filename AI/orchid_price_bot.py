"""LanCare Hub orchid price collector and six-month aggregation tool.

This is a source-backed collector, not a generative price predictor. It keeps
the source URL, observed date, unit and raw price range so every aggregate can
be audited. Pages without a publication date are treated as a current listing
snapshot, not as historical observations.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import statistics
import sys
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Iterable

import requests
from bs4 import BeautifulSoup


USER_AGENT = "LanCareHub-OrchidPriceBot/0.1 (+research; contact project team)"


@dataclass
class PriceObservation:
    orchid_type: str
    price_low_vnd: int
    price_high_vnd: int
    unit: str
    observed_date: str
    date_basis: str
    source_name: str
    source_url: str
    note: str = ""

    @property
    def midpoint_vnd(self) -> float:
        return (self.price_low_vnd + self.price_high_vnd) / 2


SOURCES = [
    {
        "name": "Hoa 10h - orchid reference table",
        "url": "https://hoa10h.vn/lan-ho-diep/",
        "kind": "hoa10h",
    },
    {
        "name": "Cây Cảnh Phương Nam - Dendrobium product",
        "url": "https://caycanhphuongnam.vn/hoa-lan/lan-dendrobium.html",
        "kind": "phuongnam",
    },
    {
        "name": "Botanica Flower - orchid products",
        "url": "https://botanicaflower.vn/collections/orchid-en",
        "kind": "botanica",
    },
    {
        "name": "Hoa Lang Thang - Hanoi orchid price guide",
        "url": "https://hoalangthang.com/en/flower-prices-hanoi",
        "kind": "hoalangthang",
    },
    {
        "name": "Shop Hoa Vũng Tàu - Phalaenopsis listings",
        "url": "https://shophoavungtau.com/danh-muc/hoa-lan-ho-diep",
        "kind": "vungtau",
    },
    {
        "name": "Tạp chí Việt Nam Hương Sắc - Dendrobium market report",
        "url": "https://tapchivietnamhuongsac.vn/tu-5-gio-lan-lam-canh-lao-nong-tphcm-gay-dung-vuon-lan-tien-ty-6818.html",
        "kind": "huongsac",
        "published_date": "2026-08-08",
    },
]


def clean_text(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    return " ".join(soup.get_text(" ", strip=True).split())


def money(value: str) -> int:
    value = value.strip().lower().replace(" ", "")
    if value.endswith("m"):
        return round(float(value[:-1].replace(",", ".")) * 1_000_000)
    digits = re.sub(r"[^0-9]", "", value)
    if not digits:
        raise ValueError(f"Cannot parse price: {value}")
    return int(digits)


def date_from_source(source: dict, text: str, observed: date) -> tuple[str, str]:
    if source.get("published_date"):
        return source["published_date"], "published"
    # A page-level date is useful when present, but do not pretend a generic
    # year label is a historical observation.
    match = re.search(r"(?:updated|cập nhật|published|published on)[^0-9]{0,20}(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})", text, re.I)
    if match:
        y, m, d = map(int, match.groups())
        return date(y, m, d).isoformat(), "published"
    return observed.isoformat(), "observed"


def obs(source: dict, low: str, high: str, orchid_type: str, unit: str, observed: date, text: str, note: str = "") -> PriceObservation:
    d, basis = date_from_source(source, text, observed)
    return PriceObservation(orchid_type, money(low), money(high), unit, d, basis, source["name"], source["url"], note)


def parse_source(source: dict, html: str, observed: date) -> list[PriceObservation]:
    text = clean_text(html)
    kind = source["kind"]
    rows: list[PriceObservation] = []
    if kind == "hoa10h":
        patterns = [
            (r"Lan Hồ Điệp \(1 cành\)\s*([\d.]+)\s*[–-]\s*([\d.]+)", "Phalaenopsis", "VND/stem"),
            (r"Lan Hồ Điệp chậu 5 cành\s*([\d.]+)\s*[–-]\s*([\d.]+)", "Phalaenopsis", "VND/pot"),
            (r"Lan Dendrobium\s*([\d.]+)\s*[–-]\s*([\d.]+)", "Dendrobium", "VND/pot"),
            (r"Lan Vũ Nữ\s*([\d.]+)\s*[–-]\s*([\d.]+)", "Oncidium", "VND/pot"),
            (r"Lan Cattleya\s*([\d.]+)\s*[–-]\s*([\d.]+)", "Cattleya", "VND/pot"),
            (r"Lan rừng\s*([\d.]+)\s*[–-]\s*([\d.]+)", "Wild orchid", "VND/pot"),
        ]
        for pattern, name, unit in patterns:
            m = re.search(pattern, text, re.I)
            if m:
                rows.append(obs(source, m.group(1), m.group(2), name, unit, observed, text, "Published page gives a reference range."))
    elif kind == "phuongnam":
        m = re.search(r"Lan Dendrobium.{0,600}?Giá bán:\s*([\d,.]+)đ", text, re.I)
        if m:
            rows.append(obs(source, m.group(1), m.group(1), "Dendrobium", "VND/pot", observed, text, "Single listed product price."))
    elif kind == "botanica":
        # Product names and prices are repeated in the rendered page text.
        patterns = [
            (r"Mini Violet Orchid\s*([\d,.]+)₫", "Phalaenopsis", "VND/pot"),
            (r"Mini White Orchid\s*([\d,.]+)₫", "Phalaenopsis", "VND/pot"),
            (r"Oriental Orchid\s*([\d,.]+)₫", "Oriental orchid", "VND/pot"),
            (r"Pink Orchid\s*([\d,.]+)₫", "Phalaenopsis pink", "VND/pot"),
            (r"White Orchid - (\d+) Stems\s*([\d,.]+)₫", "Phalaenopsis white", "VND/pot"),
            (r"Yellow Orchid - (\d+) Stems\s*([\d,.]+)₫", "Phalaenopsis yellow", "VND/pot"),
        ]
        for pattern, name, unit in patterns:
            m = re.search(pattern, text, re.I)
            if not m:
                continue
            price = m.group(2) if len(m.groups()) == 2 else m.group(1)
            rows.append(obs(source, price, price, name, unit, observed, text, "Single listed product price."))
    elif kind == "hoalangthang":
        m = re.search(r"Phalaenopsis orchid\s*\|\s*([\d.]+M)\s*[–-]\s*([\d.]+M)", text, re.I)
        if m:
            rows.append(obs(source, m.group(1), m.group(2), "Phalaenopsis", "VND/pot", observed, text, "Monthly shop price range."))
    elif kind == "vungtau":
        for m in re.finditer(r"Hoa Lan\s*(?:0?\d+)\s*([\d.]+)\s*₫", text, re.I):
            rows.append(obs(source, m.group(1), m.group(1), "Phalaenopsis", "VND/pot", observed, text, "Individual shop listing."))
    elif kind == "huongsac":
        m = re.search(r"giá từ vài chục nghìn đồng đến hơn 1 triệu đồng mỗi giò", text, re.I)
        if m:
            rows.append(obs(source, "30000", "1000000", "Dendrobium", "VND/pot", observed, text, "Article states a broad market range; lower bound is interpreted as 30,000 VND."))
    return rows


def fetch(source: dict) -> tuple[str, str | None]:
    try:
        r = requests.get(source["url"], headers={"User-Agent": USER_AGENT}, timeout=30)
        r.raise_for_status()
        return r.text, None
    except Exception as exc:  # keep partial results from other sources
        return "", f"{type(exc).__name__}: {exc}"


def aggregate(rows: Iterable[PriceObservation]) -> list[dict]:
    groups: dict[tuple[str, str], list[PriceObservation]] = {}
    for row in rows:
        groups.setdefault((row.orchid_type, row.unit), []).append(row)
    result = []
    for (orchid_type, unit), values in sorted(groups.items()):
        mids = [x.midpoint_vnd for x in values]
        result.append({
            "orchid_type": orchid_type,
            "unit": unit,
            "observations": len(values),
            "sources": len({x.source_url for x in values}),
            "average_midpoint_vnd": round(statistics.mean(mids)),
            "median_midpoint_vnd": round(statistics.median(mids)),
            "observed_low_vnd": min(x.price_low_vnd for x in values),
            "observed_high_vnd": max(x.price_high_vnd for x in values),
            "date_min": min(x.observed_date for x in values),
            "date_max": max(x.observed_date for x in values),
        })
    return result


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect and average orchid prices from public Vietnamese sources.")
    parser.add_argument("--as-of", default=date.today().isoformat(), help="Aggregation date YYYY-MM-DD")
    parser.add_argument("--out-dir", default="outputs/orchid_price", help="Output directory")
    args = parser.parse_args()
    as_of = date.fromisoformat(args.as_of)
    cutoff = as_of - timedelta(days=183)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    observations: list[PriceObservation] = []
    errors: list[dict] = []
    for source in SOURCES:
        html, error = fetch(source)
        if error:
            errors.append({"source": source["name"], "url": source["url"], "error": error})
            continue
        parsed = parse_source(source, html, as_of)
        for row in parsed:
            if cutoff.isoformat() <= row.observed_date <= as_of.isoformat():
                observations.append(row)

    summary = aggregate(observations)
    payload = {
        "generated_at": as_of.isoformat(),
        "window_start": cutoff.isoformat(),
        "window_end": as_of.isoformat(),
        "method": "midpoint of each source price range, then arithmetic mean by orchid type and unit",
        "coverage_note": "Rows dated by fetch time are current listing snapshots; they are not a substitute for six months of archived observations.",
        "observation_count": len(observations),
        "source_count": len({x.source_url for x in observations}),
        "summary": summary,
        "observations": [asdict(x) | {"midpoint_vnd": round(x.midpoint_vnd)} for x in observations],
        "fetch_errors": errors,
    }
    (out_dir / "orchid_price_report.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    write_csv(out_dir / "orchid_price_summary.csv", summary)
    write_csv(out_dir / "orchid_price_observations.csv", payload["observations"])

    print(f"Window: {cutoff} to {as_of}")
    print(f"Observations: {len(observations)} from {len({x.source_url for x in observations})} sources")
    if not observations:
        print("No dated observations were collected.", file=sys.stderr)
        return 2
    for row in summary:
        print(f"{row['orchid_type']}: {row['average_midpoint_vnd']:,} {row['unit']} ({row['observations']} observations)")
    if errors:
        print(f"Fetch errors: {len(errors)}; see {out_dir / 'orchid_price_report.json'}")
    print(f"Wrote {out_dir / 'orchid_price_summary.csv'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
