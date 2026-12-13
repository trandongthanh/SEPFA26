'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Checkbox, Form, Input, InputNumber, Select, Spin } from 'antd';
import type { FormInstance } from 'antd';
import { api } from '@/lib/api';
import {
  CARE_LIST_ITEM_MAX,
  CARE_LIST_MAX_ITEMS,
  CARE_SCHEDULE_MAX_TASKS,
  CARE_TASK_CATEGORIES,
  CARE_TASK_DETAIL_MAX,
  CARE_TASK_LABELS,
  COMMITTED_METRICS,
  COMMITTED_METRIC_LABELS,
  MONITORING_COMMITMENTS,
  MONITORING_COMMITMENT_LABELS,
  SYSTEM_REPORT_REQUIREMENTS,
  CUSTOM_SPECIES_MAX,
  CUSTOM_SPECIES_NAME_MAX,
  SUITABLE_SPECIES_CODES_MAX,
  CareTask,
  SuitableSpecies,
  expandCareCalendar,
} from '@/lib/care-plan';
import CareCalendarView from './CareCalendarView';

const label = (text: string, required?: boolean) => (
  <span className="font-semibold text-xs text-[#1E1B2E]">
    {required && <span className="text-[#E53E3E] mr-1">*</span>}
    {text}
  </span>
);

function Section({ title, hint, required, children }: { title: string; hint?: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div className="pt-4 border-t border-[#ECE7FA] space-y-3">
      <div>
        <div className="text-sm font-bold text-[#1E1B2E]">{required && <span className="text-[#E53E3E] mr-1">*</span>}{title}</div>
        {hint && <div className="text-xs text-[#6E6A8A]">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

/** Danh sách dòng chữ (Gồm / Không gồm / Điều kiện nhận cây): 1–10 dòng, mỗi dòng ≤ 150 ký tự. */
function TextList({ name, required, placeholder, addText }: { name: string; required?: boolean; placeholder: string; addText: string }) {
  return (
    <Form.List
      name={name}
      rules={required ? [{ validator: async (_, v) => { if (!v || v.length < 1) throw new Error('Cần ít nhất 1 dòng'); } }] : []}
    >
      {(fields, { add, remove }, { errors }) => (
        <div className="space-y-2">
          {fields.map((f) => (
            <div key={f.key} className="flex items-start gap-2">
              <Form.Item {...f} className="!mb-0 flex-1" rules={[{ required: true, whitespace: true, message: 'Nhập nội dung hoặc xoá dòng này' }, { max: CARE_LIST_ITEM_MAX }]}>
                <Input maxLength={CARE_LIST_ITEM_MAX} placeholder={placeholder} className="!rounded-xl" />
              </Form.Item>
              <Button type="text" icon={<DeleteOutlined />} onClick={() => remove(f.name)} className="!text-[#8B86A4] hover:!text-[#E53E3E]" aria-label="Xoá dòng" />
            </div>
          ))}
          {fields.length < CARE_LIST_MAX_ITEMS && (
            <Button type="dashed" icon={<PlusOutlined />} onClick={() => add('')} className="!rounded-xl !text-[#6027D2]">
              {addText}
            </Button>
          )}
          <Form.ErrorList errors={errors} />
        </div>
      )}
    </Form.List>
  );
}

/** Ô chọn nhiều loại lan từ danh mục (GET /orchid-species, tìm không dấu). Giá trị = mảng code. */
function SpeciesSelect({ value, onChange, initial }: { value?: string[]; onChange?: (v: string[]) => void; initial: SuitableSpecies[] }) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>(
    initial.filter((s) => s.code).map((s) => ({ value: s.code!, label: s.name })),
  );
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const search = (q: string) => {
    const id = ++seq.current;
    setLoading(true);
    api
      .get<{ code: string; vietnameseName: string; scientificName: string }[]>('/api/v1/orchid-species', { params: { q: q || undefined, limit: 20 } })
      .then((r) => {
        if (id !== seq.current) return;
        setOptions((prev) => {
          const keep = prev.filter((o) => value?.includes(o.value));
          const fresh = r.data.map((s) => ({ value: s.code, label: s.vietnameseName }));
          return [...keep, ...fresh.filter((f) => !keep.some((k) => k.value === f.value))];
        });
      })
      .finally(() => id === seq.current && setLoading(false));
  };
  useEffect(() => search(''), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Select
      mode="multiple"
      value={value}
      onChange={onChange}
      options={options}
      filterOption={false}
      onSearch={search}
      notFoundContent={loading ? <Spin size="small" /> : 'Không thấy loại lan này'}
      placeholder="Chọn loại lan"
      maxCount={SUITABLE_SPECIES_CODES_MAX}
      className="w-full"
    />
  );
}

export interface CarePlanFormValues {
  careSchedule: Array<{ category: string; repeat: 'EVERY' | 'ONCE'; everyDays?: number; startDay: number; detail: string }>;
  inclusions: string[];
  exclusions: string[];
  acceptanceConditions: string[];
  careEnvironment: { tempMinC: number; tempMaxC: number; humidityMinPct: number; humidityMaxPct: number; lightMinLux: number; lightMaxLux: number };
  committedMetrics: string[];
  suitableSpeciesCodes: string[];
  customSpeciesNames: string[];
  monitoringCommitments: string[];
}

/** Form → careSchedule đúng DTO BE (everyDays null = chỉ 1 lần). */
export function toCareTasks(rows: CarePlanFormValues['careSchedule'] | undefined): CareTask[] {
  return (rows ?? [])
    .filter((r) => r && r.category)
    .map((r) => ({
      category: r.category as CareTask['category'],
      everyDays: r.repeat === 'ONCE' ? null : Number(r.everyDays ?? 1),
      startDay: Number(r.startDay ?? 1),
      detail: (r.detail ?? '').trim(),
    }));
}

/** Các phần gói chi tiết trong form tạo / sửa gói (BE bắt buộc khi tạo và cả khi sửa). */
export default function CarePlanFields({ form, initialSpecies }: { form: FormInstance; initialSpecies: SuitableSpecies[] }) {
  const durationDays = Form.useWatch('durationDays', form) ?? 30;
  const reportFrequencyDays = Form.useWatch('reportFrequencyDays', form) ?? 7;
  const schedule = Form.useWatch('careSchedule', form);
  const [showPreview, setShowPreview] = useState(false);
  const calendar = useMemo(
    () => expandCareCalendar({ durationDays: Number(durationDays) || 1, reportFrequencyDays: Number(reportFrequencyDays) || 1, careSchedule: toCareTasks(schedule) }),
    [durationDays, reportFrequencyDays, schedule],
  );

  return (
    <>
      <Section title="Lộ trình chăm sóc" required hint="Ngày 1 là ngày vườn nhận cây.">
        <Form.List
          name="careSchedule"
          rules={[{ validator: async (_, v) => { if (!v || v.length < 1) throw new Error('Cần ít nhất 1 việc trong lộ trình'); } }]}
        >
          {(fields, { add, remove }, { errors }) => (
            <div className="space-y-2">
              {fields.length > 0 && (
                <div className="hidden md:grid grid-cols-[132px_172px_104px_minmax(0,1fr)_32px] gap-2 text-[11px] font-semibold text-[#8B86A4] px-1">
                  <span>Việc</span><span>Lặp lại</span><span>Từ ngày</span><span>Làm thế nào</span><span />
                </div>
              )}
              {fields.map((f) => {
                const repeat = form.getFieldValue(['careSchedule', f.name, 'repeat']);
                return (
                  <div key={f.key} className="grid grid-cols-1 md:grid-cols-[132px_172px_104px_minmax(0,1fr)_32px] gap-2 [&_.ant-input-number-group-addon]:!px-2 items-start p-2 md:p-0 rounded-xl bg-[#FBFAFE] md:bg-transparent">
                    <Form.Item name={[f.name, 'category']} className="!mb-0" rules={[{ required: true, message: 'Chọn việc' }]}>
                      <Select options={CARE_TASK_CATEGORIES.map((c) => ({ value: c, label: CARE_TASK_LABELS[c] }))} placeholder="Việc" />
                    </Form.Item>
                    <div className="flex gap-1.5">
                      <Form.Item name={[f.name, 'repeat']} className="!mb-0 flex-1" initialValue="EVERY">
                        <Select options={[{ value: 'EVERY', label: 'Mỗi' }, { value: 'ONCE', label: 'Chỉ 1 lần' }]} />
                      </Form.Item>
                      {repeat !== 'ONCE' && (
                        <Form.Item name={[f.name, 'everyDays']} className="!mb-0 w-[90px] shrink-0" rules={[{ required: true, message: ' ' }]}>
                          <InputNumber min={1} precision={0} placeholder="N" addonAfter="ngày" className="!w-full" />
                        </Form.Item>
                      )}
                    </div>
                    <Form.Item name={[f.name, 'startDay']} className="!mb-0" rules={[{ required: true, message: 'Nhập ngày' }]}>
                      <InputNumber min={1} precision={0} addonBefore="Ngày" className="!w-full" />
                    </Form.Item>
                    <Form.Item
                      name={[f.name, 'detail']}
                      className="!mb-0"
                      rules={[{ required: true, whitespace: true, message: 'Ghi cách làm' }, { min: 2, message: 'Tối thiểu 2 ký tự' }, { max: CARE_TASK_DETAIL_MAX }]}
                    >
                      <Input maxLength={CARE_TASK_DETAIL_MAX} placeholder="VD: Sáng sớm, tưới đẫm giá thể" />
                    </Form.Item>
                    <Button type="text" icon={<DeleteOutlined />} onClick={() => remove(f.name)} className="!text-[#8B86A4] hover:!text-[#E53E3E]" aria-label="Xoá việc" />
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center gap-3">
                {fields.length < CARE_SCHEDULE_MAX_TASKS && (
                  <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ repeat: 'EVERY', everyDays: 2, startDay: 1 })} className="!rounded-xl !text-[#6027D2]">
                    Thêm việc
                  </Button>
                )}
                <Button type="link" onClick={() => setShowPreview((v) => !v)} className="!px-0 !text-[#6027D2] !font-semibold ml-auto">
                  {showPreview ? 'Ẩn lịch dự kiến' : `Xem lịch dự kiến ${durationDays || ''} ngày`}
                </Button>
              </div>
              <Form.ErrorList errors={errors} />
              {showPreview && <CareCalendarView days={calendar.days} durationDays={calendar.durationDays} note={calendar.note} />}
            </div>
          )}
        </Form.List>
      </Section>

      <Section title="Gói có gì">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            {label('Có trong gói', true)}
            <TextList name="inclusions" required placeholder="VD: Tưới, bón phân theo lộ trình" addText="Thêm dòng" />
          </div>
          <div className="space-y-2">
            {label('Không có trong gói')}
            <TextList name="exclusions" placeholder="VD: Chữa bệnh nặng" addText="Thêm dòng" />
          </div>
        </div>
      </Section>

      <Section title="Điều kiện nhận cây" required>
        <TextList name="acceptanceConditions" required placeholder="VD: Chậu có lỗ thoát nước" addText="Thêm điều kiện" />
      </Section>

      <Section title="Môi trường cam kết" required>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            { k: 'temp', t: 'Nhiệt độ (°C)', min: -10, max: 60, step: 0.5, precision: 1 },
            { k: 'humidity', t: 'Độ ẩm (%)', min: 0, max: 100, step: 1, precision: 1 },
            { k: 'light', t: 'Ánh sáng (lux)', min: 0, max: 200000, step: 1000, precision: 0 },
          ].map((m) => {
            const minKey = m.k === 'temp' ? 'tempMinC' : m.k === 'humidity' ? 'humidityMinPct' : 'lightMinLux';
            const maxKey = m.k === 'temp' ? 'tempMaxC' : m.k === 'humidity' ? 'humidityMaxPct' : 'lightMaxLux';
            return (
              <div key={m.k} className="space-y-1.5">
                {label(m.t)}
                <div className="flex items-center gap-1.5">
                  <Form.Item name={['careEnvironment', minKey]} className="!mb-0 flex-1" rules={[{ required: true, message: 'Bắt buộc' }]}>
                    <InputNumber min={m.min} max={m.max} step={m.step} precision={m.precision} placeholder="Thấp nhất" className="!w-full" />
                  </Form.Item>
                  <span className="text-[#8B86A4]">–</span>
                  <Form.Item
                    name={['careEnvironment', maxKey]}
                    className="!mb-0 flex-1"
                    dependencies={[['careEnvironment', minKey]]}
                    rules={[
                      { required: true, message: 'Bắt buộc' },
                      ({ getFieldValue }) => ({
                        validator: async (_, v) => {
                          const lo = getFieldValue(['careEnvironment', minKey]);
                          if (v != null && lo != null && Number(lo) >= Number(v)) throw new Error('Cao nhất phải lớn hơn thấp nhất');
                        },
                      }),
                    ]}
                  >
                    <InputNumber min={m.min} max={m.max} step={m.step} precision={m.precision} placeholder="Cao nhất" className="!w-full" />
                  </Form.Item>
                </div>
              </div>
            );
          })}
        </div>
      </Section>

      {/* Mỗi kỳ báo cáo nộp gì: bộ tối thiểu của hệ thống (khoá, BE luôn đòi) + cam kết thêm của gói + chỉ số đo */}
      <Section title="Mỗi kỳ báo cáo nộp gì">
        <div className="space-y-3">
          <div className="space-y-1.5">
            {label('Mọi gói đều nộp')}
            <div className="grid grid-cols-1 gap-y-1.5">
              {SYSTEM_REPORT_REQUIREMENTS.map((t) => (
                <Checkbox key={t} checked disabled className="[&_.ant-checkbox-disabled+span]:!text-[#4B4764]">
                  {t}
                </Checkbox>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            {label('Ảnh và số đo gói cam kết thêm')}
            <Form.Item name="monitoringCommitments" className="!mb-0">
              <Checkbox.Group className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-y-2" options={MONITORING_COMMITMENTS.map((m) => ({ value: m, label: MONITORING_COMMITMENT_LABELS[m] }))} />
            </Form.Item>
          </div>
          <div className="space-y-1.5">
            {label('Chỉ số đo từng cây')}
            <Form.Item name="committedMetrics" className="!mb-0">
              <Checkbox.Group className="grid grid-cols-2 md:grid-cols-4 gap-y-2" options={COMMITTED_METRICS.map((m) => ({ value: m, label: COMMITTED_METRIC_LABELS[m] }))} />
            </Form.Item>
          </div>
        </div>
      </Section>

      <Section title="Loại lan phù hợp">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            {label('Chọn từ danh mục')}
            <Form.Item name="suitableSpeciesCodes" className="!mb-0">
              <SpeciesSelect initial={initialSpecies} />
            </Form.Item>
          </div>
          <div className="space-y-1.5">
            {label('Loại khác')}
            <Form.Item
              name="customSpeciesNames"
              className="!mb-0"
              rules={[{ validator: async (_, v: string[] = []) => { if (v.some((n) => n.trim().length < 2 || n.length > CUSTOM_SPECIES_NAME_MAX)) throw new Error(`Mỗi tên 2–${CUSTOM_SPECIES_NAME_MAX} ký tự`); } }]}
            >
              <CustomSpeciesInput />
            </Form.Item>
          </div>
        </div>
      </Section>
    </>
  );
}

/** Gói đang có → giá trị form (sửa gói). Gói cũ chưa khai → để trống cho vườn điền. */
export function carePlanToForm(pkg: {
  careSchedule?: CareTask[] | null;
  inclusions?: string[] | null;
  exclusions?: string[] | null;
  acceptanceConditions?: string[] | null;
  careEnvironment?: CarePlanFormValues['careEnvironment'] | null;
  committedMetrics?: string[] | null;
  suitableSpecies?: SuitableSpecies[] | null;
  monitoringCommitments?: string[] | null;
}) {
  return {
    careSchedule: (pkg.careSchedule ?? []).map((t) => ({
      category: t.category,
      repeat: t.everyDays === null ? 'ONCE' : 'EVERY',
      everyDays: t.everyDays ?? undefined,
      startDay: t.startDay,
      detail: t.detail,
    })),
    inclusions: pkg.inclusions ?? [''],
    exclusions: pkg.exclusions ?? [],
    acceptanceConditions: pkg.acceptanceConditions ?? [''],
    careEnvironment: pkg.careEnvironment ?? undefined,
    committedMetrics: pkg.committedMetrics ?? [],
    monitoringCommitments: pkg.monitoringCommitments ?? [],
    suitableSpeciesCodes: (pkg.suitableSpecies ?? []).filter((s) => s.code).map((s) => s.code!),
    customSpeciesNames: (pkg.suitableSpecies ?? []).filter((s) => !s.code).map((s) => s.name),
  };
}

/** Ô "Loại khác": gõ tên rồi bấm ra ngoài là tự thêm (Enter vẫn thêm được) — không mất chữ đang gõ dở. */
function CustomSpeciesInput({ value = [], onChange }: { value?: string[]; onChange?: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const commit = () => {
    const name = text.trim();
    setText('');
    if (!name || value.includes(name) || value.length >= CUSTOM_SPECIES_MAX) return;
    onChange?.([...value, name]);
  };
  return (
    <Select
      mode="tags"
      open={false}
      value={value}
      onChange={(v) => {
        setText('');
        onChange?.(v);
      }}
      searchValue={text}
      onSearch={setText}
      onBlur={commit}
      maxCount={CUSTOM_SPECIES_MAX}
      placeholder="Gõ tên"
      className="w-full"
    />
  );
}
