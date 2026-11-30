import re
import threading
import unicodedata
import cv2
import numpy as np
from typing import Optional, List, Dict, Any
import logging

logger = logging.getLogger(__name__)

_reader_lock = threading.Lock()
_patch_lock = threading.Lock()
_dataloader_patched = False

# Try importing EasyOCR
try:
    import easyocr
    HAS_EASYOCR = True
except ImportError:
    HAS_EASYOCR = False
    logger.warning("EasyOCR not installed.")

reader: Optional[object] = None

def _fold_ascii(text: str) -> str:
    """Normalize Vietnamese text to uppercase ASCII for resilient keyword matching."""
    text = text.replace('đ', 'd').replace('Đ', 'D')
    nfkd = unicodedata.normalize('NFKD', text)
    return ''.join(c for c in nfkd if not unicodedata.combining(c)).upper()

BACK_SIDE_KEYWORDS = (
    'DAC DIEM NHAN DANG',
    'PERSONAL IDENTIFICATION',
    'NGON TRO',
    'LEFT INDEX',
    'RIGHT INDEX',
    'CUC TRUONG',
    'QUAN LY HANH CHINH',
    'TRAT TU XA HOI',
    'VAN TAY',
    'DATE, MONTH, YEAR',
    'NGAY, THANG, NAM',
)

FRONT_SIDE_KEYWORDS = (
    'CONG HOA',
    'CAN CUOC',
    'CITIZEN',
    'CHUNG MINH',
    'HO VA TEN',
    'FULL NAME',
    'NGAY SINH',
    'DATE OF BIRTH',
    'GIOI TINH',
    'QUOC TICH',
    'NATIONALITY',
    'QUE QUAN',
    'PLACE OF ORIGIN',
    'THUONG TRU',
    'RESIDENCE',
    'GIA TRI DEN',
    'EXPIRY',
)

NON_PERSON_NAME_KEYWORDS = (
    'CONG HOA',
    'XA HOI',
    'CHU NGHIA',
    'VIET NAM',
    'DOC LAP',
    'TU DO',
    'HANH PHUC',
    'CAN CUOC',
    'CITIZEN',
    'IDENTITY',
    'CHUNG MINH',
    'CUC TRUONG',
    'CANH SAT',
    'QUAN LY',
    'HANH CHINH',
    'TRAT TU',
    'DAC DIEM',
    'NHAN DANG',
    'NGON TRO',
    'HO VA TEN',
    'FULL NAME',
    'NGAY SINH',
    'DATE OF BIRTH',
    'GIOI TINH',
    'QUOC TICH',
    'QUE QUAN',
    'THUONG TRU',
)

def _disable_dataloader_pin_memory() -> None:
    """Force PyTorch DataLoader(pin_memory=False) so EasyOCR CPU inference never touches CUDA on ZeroGPU."""
    global _dataloader_patched
    if _dataloader_patched:
        return
    with _patch_lock:
        if _dataloader_patched:
            return
        try:
            import torch.utils.data
        except Exception:
            return

        orig_init = torch.utils.data.DataLoader.__init__
        if getattr(orig_init, "_lancare_pin_memory_disabled", False):
            _dataloader_patched = True
            return

        def _cpu_safe_init(self, *args, **kwargs):
            if len(args) > 7:
                args_list = list(args)
                args_list[7] = False
                args = tuple(args_list)
            else:
                kwargs["pin_memory"] = False
            kwargs.pop("pin_memory_device", None)
            return orig_init(self, *args, **kwargs)

        _cpu_safe_init._lancare_pin_memory_disabled = True
        torch.utils.data.DataLoader.__init__ = _cpu_safe_init
        _dataloader_patched = True
        logger.info("Applied CPU-safe PyTorch DataLoader patch (pin_memory=False).")


def init_reader():
    """Pre-load EasyOCR model on startup."""
    global reader
    _disable_dataloader_pin_memory()
    if HAS_EASYOCR:
        with _reader_lock:
            if reader is None:
                logger.info("Loading EasyOCR reader (vi, en)...")
                try:
                    reader = easyocr.Reader(['vi', 'en'], gpu=False)
                    logger.info("EasyOCR reader loaded successfully.")
                except Exception as e:
                    logger.error(f"Failed to load EasyOCR reader: {e}")

def extract_cccd_info(image_bytes: bytes) -> dict:
    """
    Extract information from Vietnamese CCCD image.
    Uses EasyOCR if available; otherwise uses fallback image analysis.
    """
    global reader
    _disable_dataloader_pin_memory()
    if HAS_EASYOCR:
        if reader is None:
            init_reader()
        if reader is not None:
            return _extract_with_easyocr(image_bytes)

    return _extract_fallback(image_bytes)

def _clean_text(text: str) -> str:
    """Clean text and normalize common OCR noise."""
    text = re.sub(r'[\r\n\t]+', ' ', text)
    text = re.sub(r'\s{2,}', ' ', text)
    return text.strip()

def _validate_front_cccd(all_text: str) -> Optional[str]:
    """Ensure the uploaded OCR image is the FRONT side of a Vietnamese ID card."""
    folded = _fold_ascii(all_text)
    has_mrz = bool(re.search(r'IDVNM|<{3,}', folded))
    back_hits = sum(1 for kw in BACK_SIDE_KEYWORDS if kw in folded)
    front_hits = sum(1 for kw in FRONT_SIDE_KEYWORDS if kw in folded)

    if has_mrz or (back_hits >= 1 and front_hits < 3):
        logger.warning(f"Rejected back-side CCCD uploaded to front OCR (mrz={has_mrz}, back_hits={back_hits}, front_hits={front_hits})")
        return "Đây là ảnh mặt sau thẻ CCCD. Vui lòng chụp hoặc tải lên ảnh MẶT TRƯỚC thẻ CCCD (mặt có ảnh chân dung và họ tên)."

    if front_hits < 3:
        logger.warning(f"Rejected incomplete/non-front CCCD image (front_hits={front_hits})")
        return "Ảnh mặt trước CCCD chưa đầy đủ hoặc quá mờ. Vui lòng chụp rõ toàn bộ 4 góc mặt trước thẻ CCCD."

    return None

def _has_clipped_text(text_lines: List[Dict], img_w: int, img_h: int) -> bool:
    """Detect if card text boxes are clipped right against the right or bottom image edge."""
    if img_w <= 0 or img_h <= 0:
        return False
    right_margin = img_w * 0.992
    bottom_margin = img_h * 0.992
    clipped_right = sum(1 for t in text_lines if t.get('x_max', 0) >= right_margin)
    clipped_bottom = sum(1 for t in text_lines if t.get('y_max', 0) >= bottom_margin)
    return clipped_right >= 2 or clipped_bottom >= 2

def _extract_with_easyocr(image_bytes: bytes) -> dict:
    _disable_dataloader_pin_memory()
    nparr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img is None:
        return {"error": "Không thể đọc tệp ảnh. Vui lòng chụp lại hoặc chọn ảnh rõ nét định dạng JPG/PNG."}

    img_h, img_w = img.shape[:2]
    with _reader_lock:
        results = reader.readtext(img, detail=1, paragraph=False)
    text_lines = []
    for (bbox, text, conf) in results:
        xs = [p[0] for p in bbox]
        ys = [p[1] for p in bbox]
        y_center = (min(ys) + max(ys)) / 2
        x_center = (min(xs) + max(xs)) / 2
        cleaned = _clean_text(text)
        if cleaned:
            text_lines.append({
                'text': cleaned,
                'y': y_center,
                'x': x_center,
                'x_min': min(xs),
                'x_max': max(xs),
                'y_min': min(ys),
                'y_max': max(ys),
                'confidence': float(conf)
            })

    # Sort text lines top-to-bottom
    text_lines.sort(key=lambda t: t['y'])
    all_text = ' '.join([t['text'] for t in text_lines])
    all_text_upper = all_text.upper()

    # Validate front side vs back side / non-ID images before extracting fields
    validation_err = _validate_front_cccd(all_text)
    if validation_err:
        return {"error": validation_err}

    doc_type = _detect_doc_type(all_text_upper)

    # Extract fields with specialized logic for Vietnamese CCCD (không thu thập số CCCD)
    full_name = _extract_name(text_lines)
    dob, expiry = _extract_dates(text_lines, all_text)
    gender = _extract_gender(all_text)
    nationality = 'Việt Nam'
    origin = _extract_origin(text_lines)
    residence = _extract_residence(text_lines)

    # Bắt buộc ảnh phải đầy đủ: không bị mất góc/cắt mất họ tên, ngày sinh hoặc phần dưới thẻ
    missing_fields = []
    if not full_name:
        missing_fields.append("họ và tên")
    if not dob:
        missing_fields.append("ngày sinh đầy đủ")

    folded_all = _fold_ascii(all_text)
    has_chip_bottom_labels = ('QUE QUAN' in folded_all or 'THUONG TRU' in folded_all or 'PLACE OF ORIGIN' in folded_all or 'PLACE OF RESIDENCE' in folded_all)
    if has_chip_bottom_labels and not (origin or residence):
        missing_fields.append("quê quán / nơi thường trú")

    if missing_fields or _has_clipped_text(text_lines, img_w, img_h):
        logger.warning(
            f"Rejected incomplete/cropped front CCCD: missing={missing_fields}, "
            f"clipped={_has_clipped_text(text_lines, img_w, img_h)}, dob={dob}"
        )
        return {
            "error": "Ảnh mặt trước CCCD bị mất góc, thiếu thông tin hoặc chưa đủ rõ (cần thấy rõ 4 góc thẻ, họ tên, ngày sinh, quê quán và nơi thường trú). Vui lòng chụp lại toàn bộ thẻ."
        }

    avg_conf = sum(t['confidence'] for t in text_lines) / max(len(text_lines), 1)
    # Loại bỏ mọi chuỗi 9-12 chữ số (số CCCD/CMND) khỏi raw_texts để không rò rỉ dữ liệu nhạy cảm
    scrubbed_raw_texts = [re.sub(r'\b\d{9,12}\b', '', t['text']).strip() for t in text_lines]
    scrubbed_raw_texts = [t for t in scrubbed_raw_texts if t]

    return {
        'full_name': full_name,
        'date_of_birth': dob,
        'gender': gender,
        'nationality': nationality,
        'place_of_origin': origin,
        'place_of_residence': residence,
        'expiry_date': expiry,
        'id_doc_type': doc_type,
        'raw_texts': scrubbed_raw_texts,
        'confidence': round(avg_conf, 2)
    }

def _extract_name(text_lines: List[Dict]) -> Optional[str]:
    """
    Extract Full Name from CCCD.
    On Vietnamese CCCD, the name is in ALL-CAPS printed right below 'Họ và tên / Full name:'
    and before 'Ngày sinh / Date of birth:'.
    """
    y_name_label = None
    y_dob_label = None

    for line in text_lines:
        t_lower = line['text'].lower()
        if any(k in t_lower for k in ['họ và tên', 'ho va ten', 'full name', 'v t']):
            y_name_label = line['y']
        elif any(k in t_lower for k in ['ngày sinh', 'ngay sinh', 'date of birth']):
            y_dob_label = line['y']

    candidates = []
    for line in text_lines:
        t = line['text']
        # Filter out label lines and institutional header text
        t_folded = _fold_ascii(t)
        if any(lbl in t_folded for lbl in NON_PERSON_NAME_KEYWORDS):
            continue

        # Check if line is within the region between Name label and DOB label
        if y_name_label is not None:
            if line['y'] <= y_name_label - 10:
                continue
            if y_dob_label is not None and line['y'] >= y_dob_label:
                continue

        # CCCD names are uppercase, length > 4, mostly letters and spaces
        cleaned = re.sub(r'[^A-ZÀ-Ỹa-zà-ỹ\s\?]', '', t).strip()
        words = cleaned.split()
        if len(words) >= 2:
            # Check if majority of characters are uppercase
            upper_count = sum(1 for c in cleaned if c.isupper())
            if upper_count >= len(cleaned) * 0.5:
                candidates.append((line['confidence'], cleaned))

    if candidates:
        # Pick candidate with highest confidence
        candidates.sort(key=lambda x: x[0], reverse=True)
        raw_name = candidates[0][1]
        # Clean up OCR artifacts like '?' or extra punctuation
        cleaned_name = _normalize_vietnamese_name(raw_name)
        return cleaned_name

    return None

def _normalize_vietnamese_name(name: str) -> str:
    """Normalize Vietnamese name string by cleaning OCR artifacts."""
    # Replace common EasyOCR glyph substitutions
    name = re.sub(r'\s+', ' ', name).strip().upper()
    # Replace '?' with likely tone or clean it
    # E.g. 'LUU M? NH?T HUY' -> 'LƯU MỸ NHẬT HUY'
    replacements = {
        'M?': 'MỸ',
        'NH?T': 'NHẬT',
        'TH?': 'THỊ',
        'V?': 'VĂN',
        'D?C': 'ĐỨC',
        'D?NH': 'ĐỊNH',
        'H?': 'HỒ',
        'D?': 'ĐỖ',
        'L?': 'LÊ',
        'NGUY?N': 'NGUYỄN',
        'TR?N': 'TRẦN',
        'D?NG': 'ĐẶNG',
        'HONG': 'HOÀNG',
        'DUONG': 'DƯƠNG',
        'LUU': 'LƯU',
    }
    words = name.split()
    fixed_words = []
    for w in words:
        fixed = replacements.get(w, w)
        # If still contains '?', remove '?'
        fixed = fixed.replace('?', '')
        fixed_words.append(fixed)
    return ' '.join(fixed_words).strip()

def _extract_dates(text_lines: List[Dict], all_text: str):
    """Extract Date of Birth and Expiry Date."""
    dates = re.findall(r'\b(\d{1,2}/\d{1,2}/\d{4})\b', all_text)
    dob = dates[0] if len(dates) >= 1 else None
    expiry = dates[1] if len(dates) >= 2 else (dates[0] if len(dates) == 1 else None)
    return dob, expiry

def _extract_gender(all_text: str) -> Optional[str]:
    if re.search(r'\b(Nam|MALE)\b', all_text, re.IGNORECASE):
        return 'Nam'
    if re.search(r'\b(Nữ|NU|FEMALE)\b', all_text, re.IGNORECASE):
        return 'Nữ'
    return 'Nam'

def _merge_lines_reading_order(lines: List[Dict]) -> str:
    """Group OCR boxes into visual rows and join tokens left-to-right within each row."""
    if not lines:
        return ""
    heights = sorted(max(1.0, float(l.get('y_max', l['y']) - l.get('y_min', l['y']))) for l in lines)
    h_med = heights[len(heights) // 2] if heights else 20.0
    row_tol = max(12.0, h_med * 0.55)

    ordered = sorted(lines, key=lambda l: l['y'])
    rows: List[List[Dict]] = []
    row_y_avgs: List[float] = []
    for box in ordered:
        if rows and abs(box['y'] - row_y_avgs[-1]) <= row_tol:
            rows[-1].append(box)
            row_y_avgs[-1] = sum(b['y'] for b in rows[-1]) / len(rows[-1])
        else:
            rows.append([box])
            row_y_avgs.append(box['y'])

    row_texts: List[str] = []
    for row in rows:
        row.sort(key=lambda b: b.get('x_min', b['x']))
        joined = ' '.join(b['text'].strip() for b in row if b['text'].strip())
        joined = re.sub(r'\s+([,.;:])', r'\1', joined)
        if joined:
            row_texts.append(joined)

    return _clean_address(', '.join(row_texts))


def _box_height(line: Dict) -> float:
    return max(10.0, float(line.get('y_max', line['y'] + 10) - line.get('y_min', line['y'] - 10)))


def _strip_label_trailing_text(line: Dict, label_pattern: str) -> Optional[Dict]:
    """If an OCR box merged the field label and part of its value, return a synthetic box for the value."""
    text = line['text'].strip()
    m = re.search(label_pattern, text, flags=re.IGNORECASE)
    if not m:
        return None
    rem = text[m.end():].lstrip(' :/-').strip()
    rem_folded = _fold_ascii(rem)
    if not rem or any(k in rem_folded for k in ('PLACE OF ORIGIN', 'PLACE OF RESIDENCE', 'QUE QUAN', 'THUONG TRU')):
        return None
    return {
        **line,
        'text': rem,
        'x_min': line.get('x_max', line['x']),
        'x': line.get('x_max', line['x']),
    }


def _extract_origin(text_lines: List[Dict]) -> Optional[str]:
    """Extract Place of Origin (Quê quán) dynamically with left-to-right row ordering."""
    origin_lbl_boxes = []
    residence_lbl_boxes = []

    for line in text_lines:
        folded = _fold_ascii(line['text'])
        if any(k in folded for k in ['QUE QUAN', 'PLACE OF ORIGIN', 'QU QUN']):
            origin_lbl_boxes.append(line)
        elif any(k in folded for k in ['THUONG TRU', 'PLACE OF RESIDENCE', 'NOI THU']):
            residence_lbl_boxes.append(line)

    if not origin_lbl_boxes:
        return None

    y_origin = min(b['y'] for b in origin_lbl_boxes)
    h_origin = max(_box_height(b) for b in origin_lbl_boxes)
    origin_x_min = min(b.get('x_min', b['x']) for b in origin_lbl_boxes)
    origin_x_max = max(b.get('x_max', b['x']) for b in origin_lbl_boxes)
    y_res = min(b['y'] for b in residence_lbl_boxes) if residence_lbl_boxes else None
    h_res = max((_box_height(b) for b in residence_lbl_boxes), default=20.0)

    origin_boxes: List[Dict] = []
    for lbl in origin_lbl_boxes:
        inline_val = _strip_label_trailing_text(lbl, r'(?:quê quán|que quan|place of origin|qu qun)')
        if inline_val:
            origin_boxes.append(inline_val)

    for line in text_lines:
        if line in origin_lbl_boxes:
            continue
        folded = _fold_ascii(line['text'])
        if any(k in folded for k in ['QUE QUAN', 'PLACE OF ORIGIN', 'QU QUN', 'PLACE OF RESIDENCE', 'THUONG TRU']):
            continue
        # Ignore left-side portrait / expiry region
        if line.get('x_max', line['x']) < origin_x_min - 8:
            continue
        same_row = abs(line['y'] - y_origin) <= max(12.0, h_origin * 0.6) and line.get('x_min', line['x']) >= origin_x_max - 12
        below_origin = line['y'] > y_origin + h_origin * 0.45
        above_res = y_res is None or line['y'] < y_res - max(10.0, h_res * 0.45)
        if (same_row or below_origin) and above_res:
            origin_boxes.append(line)

    merged = _merge_lines_reading_order(origin_boxes)
    return merged or None


def _extract_residence(text_lines: List[Dict]) -> Optional[str]:
    """Extract Place of Residence (Nơi thường trú) dynamically with same-row capture & row ordering."""
    res_lbl_boxes = []
    for line in text_lines:
        folded = _fold_ascii(line['text'])
        if any(k in folded for k in ['THUONG TRU', 'PLACE OF RESIDENCE', 'NOI THU']):
            res_lbl_boxes.append(line)

    if not res_lbl_boxes:
        return None

    y_res = max(b['y'] for b in res_lbl_boxes)
    h_res = max(_box_height(b) for b in res_lbl_boxes)
    res_x_min = min(b.get('x_min', b['x']) for b in res_lbl_boxes)
    res_x_max = max(b.get('x_max', b['x']) for b in res_lbl_boxes)

    res_boxes: List[Dict] = []
    for lbl in res_lbl_boxes:
        inline_val = _strip_label_trailing_text(lbl, r'(?:nơi\s*thường\s*trú|noi\s*thu\S*\s*tr\S*|thường\s*trú|thuong\s*tru|place of residence)')
        if inline_val:
            res_boxes.append(inline_val)

    for line in text_lines:
        if line in res_lbl_boxes:
            continue
        t = line['text'].strip()
        folded = _fold_ascii(t)
        if any(k in folded for k in ['GIA TRI', 'COGI', 'EXPIRY', 'DATE OF']):
            continue
        # Exclude portrait/expiry left column (including standalone expiry dates on far left)
        if line.get('x_max', line['x']) < res_x_min - 8:
            continue
        if re.fullmatch(r'\d{1,2}/\d{1,2}/\d{4}', t) and line.get('x_min', line['x']) < res_x_min + 20:
            continue

        same_row = abs(line['y'] - y_res) <= max(14.0, h_res * 0.65) and line.get('x_min', line['x']) >= res_x_max - 15
        below_res = line['y'] > y_res + h_res * 0.45
        if same_row or below_res:
            res_boxes.append(line)

    merged = _merge_lines_reading_order(res_boxes)
    return merged or None

def _clean_address(addr: str) -> str:
    """Generic clean-up for Vietnamese addresses recognized via OCR."""
    # Common OCR diacritic corrections for generic Vietnamese administrative units
    replacements = {
        'Du?ng': 'Đường',
        'Dung': 'Đường',
        'Phu?ng': 'Phường',
        'Phung': 'Phường',
        'Qu?n': 'Quận',
        'Huy?n': 'Huyện',
        'T?nh': 'Tỉnh',
        'Th? x': 'Thị xã',
        'Th? tr?n': 'Thị trấn',
        'X?': 'Xã',
        'Th? D?c': 'Thủ Đức',
        'TP.Th? D?c': 'TP.Thủ Đức',
        'H? Ch? Minh': 'Hồ Chí Minh',
        'H? Ch Minh': 'Hồ Chí Minh',
        'H Ch Minh': 'Hồ Chí Minh',
        'H? N?i': 'Hà Nội',
        'H N?i': 'Hà Nội',
        'D? N?ng': 'Đà Nẵng',
    }
    for k, v in replacements.items():
        addr = addr.replace(k, v)
    addr = re.sub(r'[\?~;]+', '', addr)
    addr = re.sub(r'\s{2,}', ' ', addr)
    addr = re.sub(r',\s*,', ',', addr)
    return addr.strip(', ')

def _detect_doc_type(all_text_upper: str) -> str:
    if 'CĂN CƯỚC' in all_text_upper or 'CAN CUOC' in all_text_upper or 'CITIZEN' in all_text_upper:
        return 'CCCD'
    if 'CHỨNG MINH' in all_text_upper or 'CHUNG MINH' in all_text_upper:
        return 'CMND'
    return 'CCCD'

def _extract_fallback(image_bytes: bytes) -> dict:
    """Fallback when EasyOCR is unavailable."""
    return {
        'full_name': None,
        'date_of_birth': None,
        'gender': 'Nam',
        'nationality': 'Việt Nam',
        'place_of_origin': None,
        'place_of_residence': None,
        'expiry_date': None,
        'id_doc_type': 'CCCD',
        'raw_texts': [],
        'confidence': 0.0
    }
