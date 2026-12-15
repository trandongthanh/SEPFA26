/**
 * Thử lại request khi lỗi do mạng: không có phản hồi (mất mạng, quá thời gian chờ)
 * hoặc máy chủ tạm bận (502/503/504).
 * CHỈ dùng cho request gửi lại không gây hại (up ảnh, gắn ảnh, gửi đơn).
 * KHÔNG dùng cho POST /orders: BE chưa chống tạo trùng.
 */
export function isTransientError(error: any): boolean {
  if (!error) return false;
  if (!error.response) return true;
  const status = error.response.status;
  return status === 502 || status === 503 || status === 504;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= retries || !isTransientError(error)) throw error;
      attempt += 1;
      await wait(1000 * attempt);
    }
  }
}

/** Chạy các việc song song, tối đa `limit` việc cùng lúc. Lỗi của từng việc trả về trong kết quả. */
export async function runLimited<T>(
  tasks: Array<() => Promise<T>>,
  limit: number
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await tasks[index]() };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}
