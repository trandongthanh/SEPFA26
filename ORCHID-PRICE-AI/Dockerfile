FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY catalog ./catalog
COPY sources ./sources
COPY demo ./demo

EXPOSE 8010
# Render truyền PORT khi chạy Web Service; local vẫn mặc định dùng 8010.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8010}"]
