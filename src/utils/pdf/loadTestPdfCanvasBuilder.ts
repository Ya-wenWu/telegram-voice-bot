/**
 * Types, Layout Constants, and A4 Multi-Page Canvas Builder for Load Test PDF Exporter.
 * Extracted from src/utils/loadTestPdfExporter.ts for DDD Infrastructure separation.
 */

import { jsPDF } from 'jspdf';

export interface PdfScenarioRow {
  id: string;
  name: string;
  config: string;
  load: string;
  requests: number;
  failures: number;
  failureRate: string;
  effectiveQps: string;
  avgMs: string;
  p50Ms: string;
  p95Ms: string;
  p99Ms: string;
  queuePeakAvg: string;
  cpuRss: string;
}

export interface PdfQueueSeries {
  label: string;
  subtitle: string;
  maxQueue: number;
  yMax: number;
  accentColor: string;
  points: Array<{ t: number; q: number; ff: number }>;
}

export interface PdfTtsRow {
  label: string;
  calls: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
}

export interface PdfFfmpegRow {
  label: string;
  reencodeMs: number;
  copyMs: number;
  speedup: string;
}

export interface PdfExpressRow {
  endpoint: string;
  requests: number;
  qps: string;
  p50Ms: string;
  p95Ms: string;
  maxMs: string;
  status: string;
}

export interface PdfBeforeAfterRow {
  metric: string;
  before: string;
  after: string;
  delta: string;
}

export interface PdfBottleneckRow {
  tier: 'P0' | 'P1' | 'P2' | 'ruled_out';
  verdict: string;
  component: string;
  evidence: string;
  recommendation: string;
  expectedImpact: string;
}

export interface LoadTestPdfPayload {
  filterSummary: string;
  scenarios: PdfScenarioRow[];
  selectedSeries: PdfQueueSeries;
  ttsRows: PdfTtsRow[];
  ffmpegRows: PdfFfmpegRow[];
  expressRows: PdfExpressRow[];
  beforeAfterRows: PdfBeforeAfterRow[];
  bottlenecks: PdfBottleneckRow[];
  recommendedEnvSnippet: string;
}

export const PAGE_W = 794;
export const PAGE_H = 1123;
const SCALE = 2;
export const MARGIN_X = 44;
export const CONTENT_W = PAGE_W - MARGIN_X * 2;
const FOOTER_Y = PAGE_H - 36;
const CONTENT_BOTTOM = PAGE_H - 64;

export const FONT_SANS =
  '"Plus Jakarta Sans", "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", system-ui, sans-serif';
export const FONT_MONO = '"JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace';

export function tierColor(tier: PdfBottleneckRow['tier']): string {
  switch (tier) {
    case 'P0':
      return '#B91C1C';
    case 'P1':
      return '#B45309';
    case 'P2':
      return '#1D4ED8';
    default:
      return '#047857';
  }
}

export class StyledPdfCanvasBuilder {
  private pages: HTMLCanvasElement[] = [];
  private ctx!: CanvasRenderingContext2D;
  public y = 0;
  private exportTimestamp: string;

  constructor(exportTimestamp: string) {
    this.exportTimestamp = exportTimestamp;
    this.addPage();
  }

  private createCanvas(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W * SCALE;
    canvas.height = PAGE_H * SCALE;
    return canvas;
  }

  public addPage(): void {
    const canvas = this.createCanvas();
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('無法建立 PDF 繪圖畫布');
    }
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);

    if (this.pages.length > 0) {
      ctx.font = `500 9.5px ${FONT_SANS}`;
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'left';
      ctx.fillText('系統壓力測試與瓶頸分析報告 · Web Voice Bot', MARGIN_X, 34);
      ctx.textAlign = 'right';
      ctx.fillText(`匯出時間：${this.exportTimestamp}`, PAGE_W - MARGIN_X, 34);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, 44);
      ctx.lineTo(PAGE_W - MARGIN_X, 44);
      ctx.stroke();
      this.y = 62;
    } else {
      this.y = 42;
    }

    this.pages.push(canvas);
    this.ctx = ctx;
  }

  public ensureSpace(neededHeight: number): void {
    if (this.y + neededHeight > CONTENT_BOTTOM) {
      this.addPage();
    }
  }

  public get context(): CanvasRenderingContext2D {
    return this.ctx;
  }

  public wrapText(text: string, maxWidth: number, font: string): string[] {
    const ctx = this.ctx;
    ctx.font = font;
    const lines: string[] = [];
    const paragraphs = text.split('\n');

    for (const para of paragraphs) {
      if (!para) {
        lines.push('');
        continue;
      }
      let current = '';
      for (const ch of para) {
        const candidate = current + ch;
        if (ctx.measureText(candidate).width > maxWidth && current.length > 0) {
          lines.push(current);
          current = ch;
        } else {
          current = candidate;
        }
      }
      if (current) lines.push(current);
    }

    return lines;
  }

  public drawRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fill?: string,
    stroke?: string,
    lineWidth = 1
  ): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  public drawSectionHeader(title: string, subtitle?: string): void {
    const needed = subtitle ? 44 : 26;
    this.ensureSpace(needed + 20);

    const ctx = this.ctx;
    ctx.textAlign = 'left';
    ctx.font = `700 13.5px ${FONT_SANS}`;
    ctx.fillStyle = '#0F172A';
    ctx.fillText(title, MARGIN_X, this.y + 13);

    if (subtitle) {
      ctx.font = `400 10px ${FONT_SANS}`;
      ctx.fillStyle = '#475569';
      const lines = this.wrapText(subtitle, CONTENT_W, `400 10px ${FONT_SANS}`);
      let sy = this.y + 28;
      for (const line of lines) {
        ctx.fillText(line, MARGIN_X, sy);
        sy += 14;
      }
      this.y = sy + 4;
    } else {
      this.y += 24;
    }
  }

  public finalizeAndSave(filename: string): void {
    const total = this.pages.length;

    this.pages.forEach((canvas, idx) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, FOOTER_Y - 14);
      ctx.lineTo(PAGE_W - MARGIN_X, FOOTER_Y - 14);
      ctx.stroke();

      ctx.font = `400 9.5px ${FONT_SANS}`;
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'left';
      ctx.fillText('Web Voice Bot · Locust 2.47.0 壓測與瓶頸驗證報告', MARGIN_X, FOOTER_Y);
      ctx.textAlign = 'right';
      ctx.fillText(`第 ${idx + 1} 頁 / 共 ${total} 頁`, PAGE_W - MARGIN_X, FOOTER_Y);
      ctx.restore();
    });

    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    this.pages.forEach((canvas, idx) => {
      if (idx > 0) doc.addPage();
      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      doc.addImage(imgData, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    });

    doc.save(filename);
  }
}
