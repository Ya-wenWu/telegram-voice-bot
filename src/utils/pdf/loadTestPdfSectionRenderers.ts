/**
 * Cover Header, KPI Strip, Scenario Table, Queue Chart, and Dual TTS/FFmpeg Card Renderers.
 * Extracted from src/utils/loadTestPdfExporter.ts for DDD Presentation Utility separation.
 */

import {
  CONTENT_W,
  FONT_MONO,
  FONT_SANS,
  type LoadTestPdfPayload,
  MARGIN_X,
  StyledPdfCanvasBuilder,
} from './loadTestPdfCanvasBuilder';

export function renderCoverAndKpiStrip(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload,
  exportTimestamp: string
): void {
  const ctx = () => builder.context;

  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, 114, 10, '#F8FAFC', '#CBD5E1', 1);

  ctx().textAlign = 'left';
  ctx().font = `700 20px ${FONT_SANS}`;
  ctx().fillStyle = '#0F172A';
  ctx().fillText('系統壓力測試與瓶頸分析報告', MARGIN_X + 20, builder.y + 32);

  ctx().font = `400 10.5px ${FONT_SANS}`;
  ctx().fillStyle = '#475569';
  const introLines = builder.wrapText(
    '使用 Locust 2.47.0 壓測真實 WorkerPool、ffmpeg 拼接、Redis 配額與實機 Express HTTP 端點，完整量化純文字、純語音與混合負載下的效能瓶頸、擴容收益與修復前後對照。',
    CONTENT_W - 40,
    `400 10.5px ${FONT_SANS}`
  );
  let introY = builder.y + 52;
  for (const line of introLines) {
    ctx().fillText(line, MARGIN_X + 20, introY);
    introY += 15;
  }

  ctx().font = `400 9.5px ${FONT_MONO}`;
  ctx().fillStyle = '#64748B';
  ctx().fillText(
    `測試環境：2 vCPU · 4,096 MB RAM · Python 3.11.2 · Node v22.23.2 · ffmpeg 4.4.2`,
    MARGIN_X + 20,
    builder.y + 92
  );
  ctx().fillText(
    `匯出時間：${exportTimestamp}  |  ${payload.filterSummary}`,
    MARGIN_X + 20,
    builder.y + 106
  );

  builder.y += 128;

  const kpiH = 74;
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, kpiH, 8, '#FFFFFF', '#E2E8F0', 1);
  const kpis = [
    {
      label: '純文字單 Worker 吞吐',
      value: '7.95 req/s',
      sub: 'P50 1,100 / P95 1,200 ms',
      valueColor: '#0F172A',
    },
    {
      label: '純語音擴容（W=1→3）',
      value: '1.98 → 5.89',
      sub: '+197% · P95 -67.3%',
      valueColor: '#047857',
    },
    {
      label: '混合負載 429 拒絕率',
      value: '81.9% → 0.0%',
      sub: '有效 QPS 2.43 → 9.70 (4×)',
      valueColor: '#047857',
    },
    {
      label: '實機 /ready 修復前後',
      value: '7,800 → 18 ms',
      sub: 'P95 -99.77% · 10s TTL',
      valueColor: '#2563EB',
    },
  ];
  const colW = CONTENT_W / 4;
  kpis.forEach((k, i) => {
    const x = MARGIN_X + i * colW;
    if (i > 0) {
      ctx().strokeStyle = '#E2E8F0';
      ctx().lineWidth = 1;
      ctx().beginPath();
      ctx().moveTo(x, builder.y + 12);
      ctx().lineTo(x, builder.y + kpiH - 12);
      ctx().stroke();
    }
    ctx().textAlign = 'left';
    ctx().font = `500 9.5px ${FONT_SANS}`;
    ctx().fillStyle = '#64748B';
    ctx().fillText(k.label, x + 12, builder.y + 22);

    ctx().font = `700 14px ${FONT_MONO}`;
    ctx().fillStyle = k.valueColor;
    ctx().fillText(k.value, x + 12, builder.y + 44);

    ctx().font = `400 8.8px ${FONT_MONO}`;
    ctx().fillStyle = '#475569';
    ctx().fillText(k.sub, x + 12, builder.y + 61);
  });

  builder.y += kpiH + 22;
}

export function renderScenarioTableSection(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload
): void {
  const ctx = () => builder.context;

  builder.drawSectionHeader(
    '01. 核心場景壓測數據總表（Locust 實測）',
    '涵蓋預設單 Worker 配置（W=1, Q=10）與瓶頸隔離擴容對照組（W=3, Q=30）。'
  );

  const sCols = [
    { label: '場景 / 配置', x: 0, w: 174, align: 'left' as const },
    { label: '併發', x: 174, w: 66, align: 'left' as const },
    { label: '總數/失敗', x: 240, w: 88, align: 'right' as const },
    { label: '有效QPS', x: 328, w: 62, align: 'right' as const },
    { label: 'Avg(ms)', x: 390, w: 58, align: 'right' as const },
    { label: 'P50(ms)', x: 448, w: 56, align: 'right' as const },
    { label: 'P95(ms)', x: 504, w: 56, align: 'right' as const },
    { label: 'Queue峰/均', x: 560, w: 66, align: 'right' as const },
    { label: 'CPU/RSS', x: 626, w: 80, align: 'right' as const },
  ];

  const rowH = 30;
  const headerH = 26;
  const tableTotalH = headerH + payload.scenarios.length * rowH;
  builder.ensureSpace(tableTotalH + 26);

  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, tableTotalH, 6, '#FFFFFF', '#CBD5E1', 1);
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, headerH, 6, '#F1F5F9');

  ctx().font = `600 9px ${FONT_SANS}`;
  ctx().fillStyle = '#475569';
  sCols.forEach((col) => {
    ctx().textAlign = col.align;
    const tx = col.align === 'right' ? MARGIN_X + col.x + col.w - 6 : MARGIN_X + col.x + 8;
    ctx().fillText(col.label, tx, builder.y + 16);
  });

  payload.scenarios.forEach((row, idx) => {
    const ry = builder.y + headerH + idx * rowH;
    if (idx % 2 === 1) {
      ctx().fillStyle = '#F8FAFC';
      ctx().fillRect(MARGIN_X + 1, ry, CONTENT_W - 2, rowH);
    }
    ctx().strokeStyle = '#E2E8F0';
    ctx().lineWidth = 0.75;
    ctx().beginPath();
    ctx().moveTo(MARGIN_X, ry);
    ctx().lineTo(MARGIN_X + CONTENT_W, ry);
    ctx().stroke();

    ctx().textAlign = 'left';
    ctx().font = `600 9.5px ${FONT_SANS}`;
    ctx().fillStyle = '#0F172A';
    ctx().fillText(row.name, MARGIN_X + 8, ry + 13);
    ctx().font = `400 8.5px ${FONT_MONO}`;
    ctx().fillStyle = '#64748B';
    ctx().fillText(row.config, MARGIN_X + 8, ry + 24);

    ctx().font = `400 8.8px ${FONT_MONO}`;
    ctx().fillStyle = '#334155';
    ctx().fillText(row.load, MARGIN_X + sCols[1].x + 8, ry + 18);

    ctx().textAlign = 'right';
    ctx().fillStyle = row.failures > 0 ? '#B91C1C' : '#047857';
    ctx().font = `${row.failures > 0 ? 600 : 400} 8.8px ${FONT_MONO}`;
    ctx().fillText(
      `${row.requests}/${row.failures} (${row.failureRate})`,
      MARGIN_X + sCols[2].x + sCols[2].w - 6,
      ry + 18
    );

    ctx().fillStyle = '#0F172A';
    ctx().font = `700 9px ${FONT_MONO}`;
    ctx().fillText(row.effectiveQps, MARGIN_X + sCols[3].x + sCols[3].w - 6, ry + 18);

    ctx().fillStyle = '#334155';
    ctx().font = `400 8.8px ${FONT_MONO}`;
    ctx().fillText(row.avgMs, MARGIN_X + sCols[4].x + sCols[4].w - 6, ry + 18);
    ctx().fillText(row.p50Ms, MARGIN_X + sCols[5].x + sCols[5].w - 6, ry + 18);

    ctx().fillStyle = '#0F172A';
    ctx().font = `600 8.8px ${FONT_MONO}`;
    ctx().fillText(row.p95Ms, MARGIN_X + sCols[6].x + sCols[6].w - 6, ry + 18);

    ctx().fillStyle = '#475569';
    ctx().font = `400 8.5px ${FONT_MONO}`;
    ctx().fillText(row.queuePeakAvg, MARGIN_X + sCols[7].x + sCols[7].w - 6, ry + 18);
    ctx().fillText(row.cpuRss, MARGIN_X + sCols[8].x + sCols[8].w - 6, ry + 18);
  });

  builder.y += tableTotalH + 12;

  ctx().textAlign = 'left';
  ctx().font = `400 8.5px ${FONT_SANS}`;
  ctx().fillStyle = '#64748B';
  ctx().fillText(
    '* 註：S3 混合負載有 81.9% 請求於入隊時立即回傳 HTTP 429 QueueFull（約 7–8 ms），成功請求文字 P95 為 3,500 ms、語音 P95 為 3,800 ms。',
    MARGIN_X,
    builder.y
  );
  builder.y += 22;
}

export function renderQueueSeriesChartSection(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload
): void {
  const ctx = () => builder.context;

  builder.ensureSpace(240);
  builder.drawSectionHeader(
    `02. 佇列深度時間序列 — ${payload.selectedSeries.label}`,
    payload.selectedSeries.subtitle
  );

  const chartBoxH = 186;
  builder.drawRoundedRect(MARGIN_X, builder.y, CONTENT_W, chartBoxH, 8, '#FFFFFF', '#CBD5E1', 1);

  const padL = 42;
  const padR = 20;
  const padT = 26;
  const padB = 28;
  const plotX = MARGIN_X + padL;
  const plotY = builder.y + padT;
  const plotW = CONTENT_W - padL - padR;
  const plotH = chartBoxH - padT - padB;
  const pts = payload.selectedSeries.points;
  const maxT = pts[pts.length - 1]?.t || 15;
  const yMax = payload.selectedSeries.yMax;

  const xOf = (t: number) => plotX + (t / maxT) * plotW;
  const yOf = (q: number) => plotY + plotH - (q / yMax) * plotH;

  ctx().textAlign = 'left';
  ctx().font = `400 8.8px ${FONT_MONO}`;
  ctx().fillStyle = '#475569';
  ctx().fillText('實線：queue_depth（0.5s 採樣）   橘點：ffmpeg_queue_length >= 1', plotX, builder.y + 16);
  if (payload.selectedSeries.maxQueue <= yMax) {
    ctx().textAlign = 'right';
    ctx().fillStyle = '#B91C1C';
    ctx().fillText(
      `紅色虛線：BOT_QUEUE_MAXSIZE = ${payload.selectedSeries.maxQueue}`,
      MARGIN_X + CONTENT_W - padR,
      builder.y + 16
    );
  }

  [0, 3, 6, 9, 10, 12].forEach((val) => {
    const gy = yOf(val);
    const isLimit = val === payload.selectedSeries.maxQueue;
    ctx().save();
    ctx().strokeStyle = isLimit ? '#DC2626' : '#E2E8F0';
    ctx().lineWidth = isLimit ? 1.2 : 0.8;
    if (isLimit) ctx().setLineDash([5, 4]);
    ctx().beginPath();
    ctx().moveTo(plotX, gy);
    ctx().lineTo(plotX + plotW, gy);
    ctx().stroke();
    ctx().restore();

    ctx().textAlign = 'right';
    ctx().font = `400 8.5px ${FONT_MONO}`;
    ctx().fillStyle = isLimit ? '#B91C1C' : '#64748B';
    ctx().fillText(String(val), plotX - 8, gy + 3);
  });

  [0, 3, 6, 9, 12, Math.round(maxT)].forEach((sec) => {
    const clamped = Math.min(sec, maxT);
    ctx().textAlign = 'center';
    ctx().font = `400 8.5px ${FONT_MONO}`;
    ctx().fillStyle = '#64748B';
    ctx().fillText(`${clamped}s`, xOf(clamped), plotY + plotH + 16);
  });

  if (pts.length > 0) {
    ctx().save();
    ctx().beginPath();
    ctx().moveTo(xOf(pts[0].t), plotY + plotH);
    pts.forEach((p) => ctx().lineTo(xOf(p.t), yOf(p.q)));
    ctx().lineTo(xOf(pts[pts.length - 1].t), plotY + plotH);
    ctx().closePath();
    ctx().fillStyle = `${payload.selectedSeries.accentColor}1C`;
    ctx().fill();

    ctx().beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx().moveTo(xOf(p.t), yOf(p.q));
      else ctx().lineTo(xOf(p.t), yOf(p.q));
    });
    ctx().strokeStyle = payload.selectedSeries.accentColor;
    ctx().lineWidth = 2;
    ctx().lineJoin = 'round';
    ctx().stroke();

    pts.forEach((p) => {
      if (p.ff > 0) {
        ctx().beginPath();
        ctx().arc(xOf(p.t), yOf(p.ff), p.ff >= 2 ? 4.5 : 3.2, 0, Math.PI * 2);
        ctx().fillStyle = '#D97706';
        ctx().fill();
        ctx().strokeStyle = '#FFFFFF';
        ctx().lineWidth = 1;
        ctx().stroke();
      }
      ctx().beginPath();
      ctx().arc(xOf(p.t), yOf(p.q), 2.5, 0, Math.PI * 2);
      ctx().fillStyle = payload.selectedSeries.accentColor;
      ctx().fill();
    });
    ctx().restore();
  }

  builder.y += chartBoxH + 22;
}

export function renderTtsAndFfmpegCards(
  builder: StyledPdfCanvasBuilder,
  payload: LoadTestPdfPayload
): void {
  const ctx = () => builder.context;
  const halfW = (CONTENT_W - 18) / 2;
  const dualCardH = 196;
  const dualY = builder.y;

  // Left card: TTS Wait
  builder.drawRoundedRect(MARGIN_X, dualY, halfW, dualCardH, 8, '#FFFFFF', '#CBD5E1', 1);
  ctx().textAlign = 'left';
  ctx().font = `700 12px ${FONT_SANS}`;
  ctx().fillStyle = '#0F172A';
  ctx().fillText('03. TTS 排隊等待時間（tts_wait_seconds）', MARGIN_X + 14, dualY + 24);
  ctx().font = `400 9px ${FONT_SANS}`;
  ctx().fillStyle = '#475569';
  ctx().fillText('基準 TTS 150ms；W=3 共用 Semaphore(3) 使 P95 +37.8%', MARGIN_X + 14, dualY + 40);

  payload.ttsRows.forEach((row, i) => {
    const by = dualY + 62 + i * 38;
    const barW = halfW - 28;
    ctx().textAlign = 'left';
    ctx().font = `600 9.5px ${FONT_SANS}`;
    ctx().fillStyle = '#0F172A';
    ctx().fillText(row.label, MARGIN_X + 14, by);

    ctx().textAlign = 'right';
    ctx().font = `400 8.5px ${FONT_MONO}`;
    ctx().fillStyle = '#475569';
    ctx().fillText(
      `Avg ${row.avgMs.toFixed(1)}ms · P95 ${row.p95Ms.toFixed(1)}ms`,
      MARGIN_X + halfW - 14,
      by
    );

    builder.drawRoundedRect(MARGIN_X + 14, by + 8, barW, 8, 4, '#F1F5F9');
    builder.drawRoundedRect(
      MARGIN_X + 14,
      by + 8,
      Math.min(barW, (row.p95Ms / 360) * barW),
      8,
      4,
      '#FCD34D'
    );
    builder.drawRoundedRect(
      MARGIN_X + 14,
      by + 8,
      Math.min(barW, (row.avgMs / 360) * barW),
      8,
      4,
      '#2563EB'
    );
  });

  ctx().textAlign = 'left';
  ctx().font = `400 8.2px ${FONT_MONO}`;
  ctx().fillStyle = '#64748B';
  ctx().fillText('深藍：Avg 等待  ·  琥珀：P95 等待', MARGIN_X + 14, dualY + dualCardH - 12);

  // Right card: ffmpeg Benchmark
  const rightX = MARGIN_X + halfW + 18;
  builder.drawRoundedRect(rightX, dualY, halfW, dualCardH, 8, '#FFFFFF', '#CBD5E1', 1);
  ctx().textAlign = 'left';
  ctx().font = `700 12px ${FONT_SANS}`;
  ctx().fillStyle = '#0F172A';
  ctx().fillText('04. ffmpeg 拼接微基準（重編碼 vs copy）', rightX + 14, dualY + 24);
  ctx().font = `400 9px ${FONT_SANS}`;
  ctx().fillStyle = '#475569';
  ctx().fillText('改用無損 -c copy 隨音長放大最高可加速 2.31×', rightX + 14, dualY + 40);

  payload.ffmpegRows.forEach((item, i) => {
    const by = dualY + 62 + i * 38;
    const barW = halfW - 28;
    ctx().textAlign = 'left';
    ctx().font = `600 9.5px ${FONT_SANS}`;
    ctx().fillStyle = '#0F172A';
    ctx().fillText(item.label, rightX + 14, by);

    ctx().textAlign = 'right';
    ctx().font = `600 8.5px ${FONT_MONO}`;
    ctx().fillStyle = '#047857';
    ctx().fillText(
      `${item.reencodeMs}ms → ${item.copyMs}ms (${item.speedup})`,
      rightX + halfW - 14,
      by
    );

    builder.drawRoundedRect(rightX + 14, by + 6, barW, 5, 2.5, '#F1F5F9');
    builder.drawRoundedRect(
      rightX + 14,
      by + 6,
      Math.min(barW, (item.reencodeMs / 250) * barW),
      5,
      2.5,
      '#334155'
    );
    builder.drawRoundedRect(rightX + 14, by + 13, barW, 5, 2.5, '#F1F5F9');
    builder.drawRoundedRect(
      rightX + 14,
      by + 13,
      Math.min(barW, (item.copyMs / 250) * barW),
      5,
      2.5,
      '#059669'
    );
  });

  ctx().textAlign = 'left';
  ctx().font = `400 8.2px ${FONT_MONO}`;
  ctx().fillStyle = '#64748B';
  ctx().fillText('深灰：libmp3lame 重編碼  ·  翠綠：-c copy 無損拼接', rightX + 14, dualY + dualCardH - 12);

  builder.y = dualY + dualCardH + 22;
}
