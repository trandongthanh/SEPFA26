import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrchidPriceReport } from './entities/orchid-price-report.entity';
import { OrchidPriceSource } from './entities/orchid-price-source.entity';
import { StartOrchidPriceScanDto } from './dto/start-orchid-price-scan.dto';
import { OrchidPriceDecisionDto } from './dto/orchid-price-decision.dto';
import { UpsertOrchidPriceSourceDto } from './dto/upsert-orchid-price-source.dto';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
export class OrchidPricesService {
  constructor(
    @InjectRepository(OrchidPriceReport)
    private readonly reportRepo: Repository<OrchidPriceReport>,
    @InjectRepository(OrchidPriceSource)
    private readonly sourceRepo: Repository<OrchidPriceSource>,
    private readonly config: ConfigService,
  ) {}

  private reportView(report: OrchidPriceReport) {
    return {
      id: report.id,
      status: report.status,
      asOf: report.asOf,
      windowStart: report.windowStart,
      windowEnd: report.windowEnd,
      method: report.method,
      report: report.report,
      fetchedSources: report.fetchedSources,
      extractedCount: report.extractedCount,
      sourceErrors: report.sourceErrors || [],
      aiJobId: report.aiJobId,
      createdAt: report.createdAt,
      reviewedAt: report.reviewedAt,
      reviewNote: report.reviewNote,
    };
  }

  async listReports() {
    const rows = await this.reportRepo.find({ order: { createdAt: 'DESC' }, take: 50 });
    return rows.map((row) => this.reportView(row));
  }

  async getReport(id: string) {
    const row = await this.reportRepo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('ORCHID_PRICE_REPORT_NOT_FOUND');
    return this.reportView(row);
  }

  async listSources() {
    return this.sourceRepo.find({ order: { createdAt: 'DESC' } });
  }

  async createSource(accountId: string, dto: UpsertOrchidPriceSourceDto) {
    const exists = await this.sourceRepo.findOne({ where: { url: dto.url } });
    if (exists) throw new ConflictException('ORCHID_PRICE_SOURCE_EXISTS');
    return this.sourceRepo.save(this.sourceRepo.create({
      name: dto.name.trim(),
      url: dto.url,
      sourceType: dto.sourceType || 'website',
      priceScope: dto.priceScope || '',
      defaultSpecies: dto.defaultSpecies || null,
      enabled: dto.enabled !== false,
      createdByAccountId: accountId,
    }));
  }

  async updateSource(id: string, dto: UpsertOrchidPriceSourceDto) {
    const row = await this.sourceRepo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('ORCHID_PRICE_SOURCE_NOT_FOUND');
    const sameUrl = await this.sourceRepo.findOne({ where: { url: dto.url } });
    if (sameUrl && sameUrl.id !== id) throw new ConflictException('ORCHID_PRICE_SOURCE_EXISTS');
    Object.assign(row, {
      name: dto.name.trim(), url: dto.url, sourceType: dto.sourceType || 'website',
      priceScope: dto.priceScope || '', defaultSpecies: dto.defaultSpecies || null,
      enabled: dto.enabled !== false,
    });
    return this.sourceRepo.save(row);
  }

  async deleteSource(id: string) {
    const row = await this.sourceRepo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('ORCHID_PRICE_SOURCE_NOT_FOUND');
    await this.sourceRepo.softRemove(row);
  }

  async startScan(accountId: string, dto: StartOrchidPriceScanDto) {
    const asOf = dto.asOf || new Date().toISOString().slice(0, 10);
    const row = await this.reportRepo.save(this.reportRepo.create({
      status: 'RUNNING', asOf, createdByAccountId: accountId,
      windowStart: null, windowEnd: null, method: null, report: null,
      fetchedSources: 0, extractedCount: 0, sourceErrors: [], aiJobId: null,
      reviewedByAccountId: null, reviewedAt: null, reviewNote: null,
    }));
    void this.runScan(row.id, asOf, dto).catch(() => undefined);
    return this.reportView(row);
  }

  private async aiFetch(path: string, init?: RequestInit) {
    const configuredUrl = this.config.get<string>('ORCHID_PRICE_AI_URL') || 'http://localhost:8010';
    // Cho phép xử lý trường hợp người dùng dán env theo dạng `https\://...` hoặc có dấu nháy.
    const base = configuredUrl.replace(/[\\"']/g, '').replace(/\/$/, '');
    const timeoutMs = this.config.get<number>('ORCHID_PRICE_AI_TIMEOUT_MS') || 30_000;
    const url = `${base}${path}`;
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', ...(init?.headers || {}) } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`ORCHID_AI_HTTP_${response.status}: ${JSON.stringify(body)}`);
      return body as any;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('ORCHID_AI_HTTP_')) throw error;
      const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
      const reason = cause?.code || cause?.message || (error instanceof Error ? error.message : String(error));
      throw new Error(`ORCHID_AI_FETCH_FAILED url=${url} cause=${reason}`);
    }
  }

  private async validateObservationsWithLlm(report: any): Promise<any | null> {
    const apiKey = this.config.get<string>('OPENAI_API_KEY');
    const observations = Array.isArray(report?.observations) ? report.observations : [];
    if (!apiKey || observations.length === 0) return null;
    const model = this.config.get<string>('OPENAI_ORCHID_PRICE_MODEL') || 'gpt-4o-mini';
    const input = observations.map((item: any, index: number) => ({
      id: index,
      species: item.species,
      price_vnd: item.price_vnd,
      observed_date: item.observed_date,
      source_name: item.source_name,
      source_url: item.source_url,
      note: item.note || '',
    }));
    const prompt = [
      'Bạn là bộ kiểm tra dữ liệu giá lan tại Việt Nam.',
      'Ưu tiên giữ mẫu thể hiện giá của cây lan trưởng thành/nguyên cây/giò/chậu cây. Nếu trang sản phẩm không ghi rõ độ trưởng thành nhưng rõ ràng đang bán cây lan, hãy giữ lại để làm ứng viên.',
      'Chỉ loại bỏ khi ngữ cảnh nói rõ giá cành hoa, bông, ngồng, kie, mầm, cây con, chai mô, phụ kiện, phí vận chuyển, nhiệt độ, giá theo cân/kg hoặc thông tin không phải giá.',
      'Loại bỏ sản phẩm có tên hoặc ngữ cảnh ghi rõ branch/cành/bông/flower stem, kể cả khi trang có chữ Add to cart.',
      'Không được sửa price_vnd, không được tạo giá mới và không được tự thêm loài. Chỉ quyết định keep hoặc reject dựa trên note/ngữ cảnh.',
      'Không loại chỉ vì tên loài đang ở dạng tiếng Anh; tên hiển thị cuối cùng lấy từ catalog tiếng Việt.',
      'Phải trả đủ đúng một decision cho mọi id.',
      JSON.stringify(input),
    ].join('\n');
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: 'Trả về JSON hợp lệ theo schema, không viết markdown.' },
          { role: 'user', content: prompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'orchid_price_validation',
            strict: true,
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                decisions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      id: { type: 'integer' },
                      keep: { type: 'boolean' },
                      reason: { type: 'string' },
                    },
                    required: ['id', 'keep', 'reason'],
                  },
                },
              },
              required: ['decisions'],
            },
          },
        },
      }),
    });
    if (!response.ok) throw new Error(`OPENAI_HTTP_${response.status}: ${await response.text()}`);
    const body = await response.json() as any;
    const content = body?.choices?.[0]?.message?.content;
    if (!content) throw new Error('OPENAI_EMPTY_RESPONSE');
    const parsed = JSON.parse(content);
    const decisions = Array.isArray(parsed.decisions) ? parsed.decisions : [];
    if (decisions.length !== observations.length) throw new Error('OPENAI_INCOMPLETE_VALIDATION');
    const byId = new Map<number, { id: number; keep: boolean; reason: string }>(decisions.map((decision: any) => [decision.id, decision] as [number, { id: number; keep: boolean; reason: string }]));
    if (observations.some((_: any, index: number) => !byId.has(index))) throw new Error('OPENAI_MISSING_OBSERVATION_DECISION');
    return {
      accepted: observations.filter((_: any, index: number) => byId.get(index)?.keep === true),
      rejected: observations.flatMap((item: any, index: number) => byId.get(index)?.keep === true ? [] : [{
        ...item,
        note: `${item.note || ''} | LLM loại: ${byId.get(index)?.reason || 'Không phù hợp giá cây trưởng thành'}`,
      }]),
    };
  }

  private async runScan(reportId: string, asOf: string, dto: StartOrchidPriceScanDto) {
    try {
      const sources = (await this.sourceRepo.find({ where: { enabled: true } })).map((source) => ({
        name: source.name, url: source.url, source_type: source.sourceType,
        price_scope: source.priceScope, ...(source.defaultSpecies ? { default_species: source.defaultSpecies } : {}),
      }));
      const catalog = await this.aiFetch('/catalog/orchids', { method: 'GET' });
      const job = await this.aiFetch('/api/v1/crawl/jobs', {
        method: 'POST',
        body: JSON.stringify({
          as_of: asOf, sources, catalog,
          discover_sources: dto.discoverSources !== false,
          discovery_limit_per_species: dto.discoveryLimitPerSpecies ?? 1,
        }),
      });
      await this.reportRepo.update(reportId, { aiJobId: job.job_id });
      let result: any;
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await sleep(2000);
        const status = await this.aiFetch(`/api/v1/crawl/jobs/${job.job_id}`, { method: 'GET' });
        if (status.status === 'completed') { result = status.result; break; }
        if (status.status === 'failed') throw new Error(status.error || 'ORCHID_AI_CRAWL_FAILED');
      }
      if (!result) throw new Error('ORCHID_AI_CRAWL_TIMEOUT');
      let report = result.report || {};
      const llmValidation = await this.validateObservationsWithLlm(report).catch(() => null);
      if (llmValidation) {
        const recalculated = await this.aiFetch('/api/v1/reports/draft', {
          method: 'POST',
          body: JSON.stringify({ as_of: asOf, observations: llmValidation.accepted }),
        });
        report = {
          ...recalculated,
          excluded_observations: [
            ...(recalculated.excluded_observations || []),
            ...llmValidation.rejected,
          ],
          method: `${recalculated.method} + LLM kiểm tra ngữ cảnh giá`,
        };
      }
      await this.reportRepo.update(reportId, {
        status: 'DRAFT', windowStart: report.window_start, windowEnd: report.window_end,
        method: report.method, report, fetchedSources: result.fetched_sources || 0,
        extractedCount: result.extracted_count || 0, sourceErrors: result.errors || [],
      });
    } catch (error) {
      await this.reportRepo.update(reportId, { status: 'FAILED', reviewNote: error instanceof Error ? error.message : String(error) });
    }
  }

  async decide(accountId: string, id: string, dto: OrchidPriceDecisionDto) {
    const row = await this.reportRepo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('ORCHID_PRICE_REPORT_NOT_FOUND');
    if (row.status !== 'DRAFT') throw new BadRequestException('ORCHID_PRICE_REPORT_NOT_REVIEWABLE');
    Object.assign(row, { status: dto.decision, reviewedByAccountId: accountId, reviewedAt: new Date(), reviewNote: dto.note || null });
    return this.reportView(await this.reportRepo.save(row));
  }

  async getCurrentApproved() {
    const row = await this.reportRepo.findOne({ where: { status: 'APPROVED' }, order: { reviewedAt: 'DESC' } });
    if (!row) return null;
    return this.reportView(row);
  }
}
