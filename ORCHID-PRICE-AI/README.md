# ORCHID-PRICE-AI

Service độc lập để thu thập và thống kê giá lan tại Việt Nam.

## Phạm vi phiên bản đầu

- Thu thập dữ liệu công khai từ website và báo chí, không thu thập từ Facebook group.
- Chuẩn hóa theo loài; danh mục hiện có 30 mục do admin cung cấp.
- Chỉ giữ dữ liệu được xác định là giá cây trưởng thành.
- Giới hạn cửa sổ thống kê theo 6 tháng tính từ thời điểm chạy.
- Lưu nguồn, URL, ngày quan sát và dữ liệu gốc để admin kiểm tra.
- Khi quét, có thể tự khám phá thêm tối đa 1–3 URL công khai cho mỗi loài qua DuckDuckGo/Jina Reader; loại bỏ Facebook, YouTube, TikTok và Zalo.
- Tạo báo cáo nháp; việc duyệt công khai sẽ do backend của hệ thống chính xử lý sau.

## Công thức giá tham khảo

```text
(giá gần đây nhất + ((giá thấp nhất + giá cao nhất) / 2)) / 2
```

Service này hiện chỉ chứa domain logic độc lập, chưa chỉnh sửa BE/FE/AI hiện có.

## Chạy local

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8010
```

API docs: `http://localhost:8010/docs`

Demo HTML: `http://localhost:8010/demo`

Nguồn giá mặc định: `GET /sources/orchid-price`. Demo cho phép thêm, bật/tắt và xóa URL nguồn bằng `localStorage`; khi bấm quét, crawler dùng các nguồn đang bật rồi tự tìm thêm nguồn theo từng loài. Các URL tự tìm nằm trong trường `discovered_sources` của response để admin kiểm tra.
