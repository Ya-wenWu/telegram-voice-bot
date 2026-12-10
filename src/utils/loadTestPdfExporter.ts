import {
  CONTENT_W,
  FONT_MONO,
  FONT_SANS,
  type LoadTestPdfPayload,
  MARGIN_X,
  StyledPdfCanvasBuilder,
  tierColor,
} from './pdf/loadTestPdfCanvasBuilder';
import {
  renderCoverAndKpiStrip,
  renderQueueSeriesChartSection,
  renderScenarioTableSection,
  renderTtsAndFfmpegCards,
} from './pdf/loadTestPdfSectionRenderers';

export type {
  LoadTestPdfPayload,
  PdfBeforeAfterRow,
  PdfBottleneckRow,
  PdfExpressRow,
  PdfFfmpegRow,
  PdfQueueSeries,
  PdfScenarioRow,
  PdfTtsRow,
} from './pdf/loadTestPdfCanvasBuilder';

function renderExpressProbesSection(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload
): void {
  const ctx = () => builder.context;

  builder.drawSectionHeader(
    '05. 實機 Express HTTP 端點壓測（S4 · 20 併發 / 10 秒）',
    '直接對運行中服務發壓，暴露無快取 /ready 觸發 python3 子行程風暴對整機尾延遲的影響。'
  );

  const eRowH = 26;
  const eHeadH = 24;
  const eTableH = eHeadH + payload.expressRows.length * eRowH;
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, eTableH, 6, '#FFFFFF', '#CBD5E1', 1);
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, eHeadH, 6, '#F1F5F9');

  const eCols = [
    { label: '端點', x: 0, w: 120, align: 'left' as const },
    { label: '請求數', x: 120, w: 58, align: 'right' as const },
    { label: 'QPS', x: 178, w: 58, align: 'right' as const },
    { label: 'P50(ms)', x: 236, w: 68, align: 'right' as const },
    { label: 'P95(ms)', x: 304, w: 68, align: 'right' as const },
    { label: 'Max(ms)', x: 372, w: 74, align: 'right' as const },
    { label: '修復後診斷與驗證', x: 446, w: 260, align: 'left' as const },
  ];

  ctx().font = `600 9px ${FONT_SANS}`;
  ctx().fillStyle = '#475569';
  eCols.forEach((col) => {
    ctx().textAlign = col.align;
    const tx = col.align === 'right' ? MARGIN_X + col.x + col.w - 8 : MARGIN_X + col.x + 10;
    ctx().fillText(col.label, tx, builder.y + 15);
  });

  payload.expressRows.forEach((row, idx) => {
    const ry = builder.y + eHeadH + idx * eRowH;
    const isCritical = row.endpoint === 'GET /ready';
    if (idx % 2 === 1) {
      ctx().fillStyle = '#F8FAFC';
      ctx().fillRect(MARGIN_X + 1, ry, CONTENT_W - 2, eRowH);
    }
    ctx().strokeStyle = '#E2E8F0';
    ctx().lineWidth = 0.75;
    ctx().beginPath();
    ctx().moveTo(MARGIN_X, ry);
    ctx().lineTo(MARGIN_X + CONTENT_W, ry);
    ctx().stroke();

    ctx().textAlign = 'left';
    ctx().font = `600 9px ${FONT_MONO}`;
    ctx().fillStyle = '#0F172A';
    ctx().fillText(row.endpoint, MARGIN_X + 10, ry + 16);

    ctx().textAlign = 'right';
    ctx().font = `400 8.8px ${FONT_MONO}`;
    ctx().fillStyle = '#334155';
    ctx().fillText(String(row.requests), MARGIN_X + eCols[1].x + eCols[1].w - 8, ry + 16);
    ctx().fillText(row.qps, MARGIN_X + eCols[2].x + eCols[2].w - 8, ry + 16);

    ctx().fillStyle = isCritical ? '#B91C1C' : '#334155';
    ctx().font = `${isCritical ? 700 : 400} 8.8px ${FONT_MONO}`;
    ctx().fillText(row.p50Ms, MARGIN_X + eCols[3].x + eCols[3].w - 8, ry + 16);
    ctx().fillText(row.p95Ms, MARGIN_X + eCols[4].x + eCols[4].w - 8, ry + 16);

    ctx().fillStyle = '#334155';
    ctx().font = `400 8.8px ${FONT_MONO}`;
    ctx().fillText(row.maxMs, MARGIN_X + eCols[5].x + eCols[5].w - 8, ry + 16);

    ctx().textAlign = 'left';
    ctx().font = `500 8.8px ${FONT_SANS}`;
    ctx().fillStyle = isCritical ? '#B91C1C' : '#047857';
    ctx().fillText(row.status, MARGIN_X + eCols[6].x + 10, ry + 16);
  });

  builder.y += eTableH + 22;
}

function renderBeforeAfterSection(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload
): void {
  const ctx = () => builder.context;

  builder.drawSectionHeader(
    '06. 瓶頸修復落地與前後實測驗證（Before vs After）',
    '完成 6 項核心修復（W=4/Q=32、PriorityQueue、ffmpeg -c copy、TTS/FFMPEG 併發配置、Redis Single-Flight、Express /ready 10s TTL 快取）後以相同併發重測。'
  );

  const baRowH = 25;
  const baHeadH = 24;
  const baTableH = baHeadH + payload.beforeAfterRows.length * baRowH;
  builder.ensureSpace(baTableH + 12);

  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, baTableH, 6, '#FFFFFF', '#CBD5E1', 1);
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, baHeadH, 6, '#F1F5F9');

  const baCols = [
    { label: '指標項目', x: 0, w: 266, align: 'left' as const },
    { label: '修復前（基準）', x: 266, w: 148, align: 'right' as const },
    { label: '修復後（實測）', x: 414, w: 148, align: 'right' as const },
    { label: '實測改善幅度', x: 562, w: 144, align: 'right' as const },
  ];

  ctx().font = `600 9px ${FONT_SANS}`;
  ctx().fillStyle = '#475569';
  baCols.forEach((col) => {
    ctx().textAlign = col.align;
    const tx = col.align === 'right' ? MARGIN_X + col.x + col.w - 10 : MARGIN_X + col.x + 10;
    ctx().fillText(col.label, tx, builder.y + 15);
  });

  payload.beforeAfterRows.forEach((row, idx) => {
    const ry = builder.y + baHeadH + idx * baRowH;
    if (idx % 2 === 1) {
      ctx().fillStyle = '#F8FAFC';
      ctx().fillRect(MARGIN_X + 1, ry, CONTENT_W - 2, baRowH);
    }
    ctx().strokeStyle = '#E2E8F0';
    ctx().lineWidth = 0.75;
    ctx().beginPath();
    ctx().moveTo(MARGIN_X, ry);
    ctx().lineTo(MARGIN_X + CONTENT_W, ry);
    ctx().stroke();

    ctx().textAlign = 'left';
    ctx().font = `500 9px ${FONT_SANS}`;
    ctx().fillStyle = '#0F172A';
    ctx().fillText(row.metric, MARGIN_X + 10, ry + 16);

    ctx().textAlign = 'right';
    ctx().font = `400 8.8px ${FONT_MONO}`;
    ctx().fillStyle = '#64748B';
    ctx().fillText(row.before, MARGIN_X + baCols[1].x + baCols[1].w - 10, ry + 16);

    ctx().font = `600 8.8px ${FONT_MONO}`;
    ctx().fillStyle = '#0F172A';
    ctx().fillText(row.after, MARGIN_X + baCols[2].x + baCols[2].w - 10, ry + 16);

    ctx().font = `700 8.8px ${FONT_MONO}`;
    ctx().fillStyle = '#047857';
    ctx().fillText(row.delta, MARGIN_X + baCols[3].x + baCols[3].w - 10, ry + 16);
  });

  builder.y += baTableH + 22;
}

function renderBottlenecksAndEnvSection(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload
): void {
  const ctx = () => builder.context;

  builder.addPage();
  builder.drawSectionHeader(
    '07. 瓶頸定位矩陣與優先級優化建議（P0 / P1 / P2）',
    '逐項排除 CPU、記憶體與 Redis，聚焦真正限制系統吞吐量與尾延遲的關鍵元件與建議行動。'
  );

  for (const item of payload.bottlenecks) {
    const titleLines = builder.wrapText(item.component, CONTENT_W - 28, `700 10.5px ${FONT_SANS}`);
    const evLines = builder.wrapText(
      `實測證據：${item.evidence}`,
      CONTENT_W - 28,
      `400 9.5px ${FONT_SANS}`
    );
    const recLines = builder.wrapText(
      `優化行動：${item.recommendation}`,
      CONTENT_W - 28,
      `400 9.5px ${FONT_SANS}`
    );

    const cardH =
      26 + titleLines.length * 14 + evLines.length * 13.5 + recLines.length * 13.5 + 24;
    builder.ensureSpace(cardH + 10);

    builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, cardH, 7, '#FFFFFF', '#CBD5E1', 1);

    let cy = builder.y + 17;
    ctx().textAlign = 'left';
    ctx().font = `700 9px ${FONT_MONO}`;
    ctx().fillStyle = tierColor(item.tier);
    ctx().fillText(item.verdict, MARGIN_X + 14, cy);

    cy += 15;
    ctx().font = `700 10.5px ${FONT_SANS}`;
    ctx().fillStyle = '#0F172A';
    for (const l of titleLines) {
      ctx().fillText(l, MARGIN_X + 14, cy);
      cy += 14;
    }

    cy += 2;
    ctx().font = `400 9.5px ${FONT_SANS}`;
    ctx().fillStyle = '#475569';
    for (const l of evLines) {
      ctx().fillText(l, MARGIN_X + 14, cy);
      cy += 13.5;
    }

    cy += 2;
    ctx().fillStyle = '#1E293B';
    for (const l of recLines) {
      ctx().fillText(l, MARGIN_X + 14, cy);
      cy += 13.5;
    }

    cy += 3;
    ctx().font = `600 9px ${FONT_MONO}`;
    ctx().fillStyle = '#047857';
    ctx().fillText(`預期收益：${item.expectedImpact}`, MARGIN_X + 14, cy);

    builder.y += cardH + 10;
  }

  const envLines = payload.recommendedEnvSnippet.split('\n');
  const codeBlockH = 34 + envLines.length * 14 + 14;
  builder.ensureSpace(codeBlockH + 24);

  builder.y += 6;
  builder.drawSectionHeader('08. 建議生產環境設定與 Prometheus 告警規則');
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, codeBlockH, 8, '#0F172A');

  ctx().textAlign = 'left';
  ctx().font = `400 9.5px ${FONT_MONO}`;
  ctx().fillStyle = '#F1F5F9';
  let codeY = builder.y + 24;
  for (const line of envLines) {
    ctx().fillStyle = line.trim().startsWith('#') ? '#94A3B8' : '#E2E8F0';
    ctx().fillText(line, MARGIN_X + 16, codeY);
    codeY += 14;
  }
}

export async function exportLoadTestReportPdf(payload: LoadTestPdfPayload): Promise<void> {
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  const now = new Date();
  const exportTimestamp = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(
    2,
    '0'
  )}/${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const builder = new StyledPdfCanvasBuilder(exportTimestamp);

  renderCoverAndKpiStrip(builder, payload, exportTimestamp);
  renderScenarioTableSection(builder, payload);
  renderQueueSeriesChartSection(builder, payload);

  builder.addPage();
  renderTtsAndFfmpegCards(builder, payload);
  renderExpressProbesSection(builder, payload);
  renderBeforeAfterSection(builder, payload);
  renderBottlenecksAndEnvSection(builder, payload);

  const dateStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`;
  builder.finalizeAndSave(`系統壓力測試與瓶頸分析報告_${dateStamp}.pdf`);
}
