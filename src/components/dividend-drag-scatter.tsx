"use client";

import { useEffect, useMemo, useRef } from "react";
import type { ECharts, EChartsCoreOption } from "echarts/core";

export type DividendDragItem = {
  symbol: string;
  name: string;
  weight: number;
  dividendYield: number;
  impact: number;
  marketValueCny: number;
  annualDividendCny: number;
  estimateAvailable: boolean;
};

let enginePromise: Promise<typeof import("echarts/core")> | null = null;

async function loadEngine() {
  if (!enginePromise)
    enginePromise = (async () => {
      const [core, charts, components, renderers] = await Promise.all([
        import("echarts/core"),
        import("echarts/charts"),
        import("echarts/components"),
        import("echarts/renderers"),
      ]);
      core.use([
        charts.ScatterChart,
        components.TooltipComponent,
        components.AriaComponent,
        components.GridComponent,
        components.MarkLineComponent,
        renderers.SVGRenderer,
      ]);
      return core;
    })();
  return enginePromise;
}

export function DividendDragScatter({
  items,
  portfolioYield,
}: {
  items: DividendDragItem[];
  portfolioYield: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ECharts | null>(null);
  const optionRef = useRef<EChartsCoreOption>({});
  const option = useMemo(
    () => buildOption(items, portfolioYield),
    [items, portfolioYield],
  );
  optionRef.current = option;

  useEffect(() => {
    let cancelled = false;
    let observer: ResizeObserver | null = null;
    loadEngine().then((engine) => {
      if (cancelled || !containerRef.current) return;
      const chart = engine.init(containerRef.current, undefined, {
        renderer: "svg",
      });
      chartRef.current = chart;
      chart.setOption(optionRef.current);
      observer = new ResizeObserver(() => chart.resize());
      observer.observe(containerRef.current);
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  return (
    <section className="dividend-drag-chart">
      <header>
        <div>
          <b>股息率拖累矩阵</b>
          <small>右下角的大红点，是高仓位、低股息率的主要拖累项</small>
        </div>
        <span>组合 {portfolioYield.toFixed(2)}%</span>
      </header>
      <div
        ref={containerRef}
        className="dividend-drag-canvas"
        role="img"
        aria-label="持仓占比与标的股息率散点图"
      />
    </section>
  );
}

function buildOption(
  items: DividendDragItem[],
  portfolioYield: number,
): EChartsCoreOption {
  const data = items.map((item) => ({
    value: [item.weight, item.dividendYield, item.marketValueCny],
    item,
    itemStyle: {
      color: !item.estimateAvailable
        ? "#9aa19d"
        : item.impact < 0
          ? "#d6534d"
          : "#2e8b67",
      opacity: 0.82,
      borderColor: "#fff",
      borderWidth: 1.5,
    },
  }));
  return {
    animationDuration: 350,
    grid: { left: 48, right: 24, top: 32, bottom: 46 },
    tooltip: {
      trigger: "item",
      confine: true,
      formatter: (params: { data: { item: DividendDragItem } }) => {
        const item = params.data.item;
        const impact = item.estimateAvailable
          ? `${item.impact >= 0 ? "+" : ""}${item.impact.toFixed(2)} 个百分点`
          : "股息数据不足";
        return `<div style="min-width:180px"><b>${escapeHtml(item.name)}</b><div style="color:#777;margin-top:2px">${escapeHtml(item.symbol)}</div><div style="margin-top:8px">持仓占比 ${item.weight.toFixed(2)}%</div><div>标的股息率 ${item.estimateAvailable ? `${item.dividendYield.toFixed(2)}%` : "暂无"}</div><div>对组合影响 ${impact}</div><div style="margin-top:5px;color:#777">全年股息 ¥${formatNumber(item.annualDividendCny)} · 市值 ¥${formatNumber(item.marketValueCny)}</div></div>`;
      },
    },
    aria: { enabled: true, decal: { show: false } },
    xAxis: {
      type: "value",
      name: "持仓占比",
      nameLocation: "middle",
      nameGap: 30,
      axisLabel: { formatter: "{value}%" },
      splitLine: { lineStyle: { color: "#edf0ed" } },
    },
    yAxis: {
      type: "value",
      name: "股息率",
      axisLabel: { formatter: "{value}%" },
      splitLine: { lineStyle: { color: "#edf0ed" } },
    },
    series: [
      {
        type: "scatter",
        data,
        symbolSize: (value: number[]) =>
          Math.max(13, Math.min(48, 10 + Math.sqrt(Math.max(value[0], 0)) * 6)),
        label: {
          show: true,
          position: "top",
          formatter: (params: { data: { item: DividendDragItem } }) =>
            params.data.item.symbol,
          color: "#4f5752",
          fontSize: 9,
        },
        labelLayout: { hideOverlap: true },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: "#436e5b", type: "dashed", width: 1.5 },
          label: {
            formatter: `组合 ${portfolioYield.toFixed(2)}%`,
            color: "#436e5b",
            position: "insideEndTop",
          },
          data: [{ yAxis: portfolioYield }],
        },
      },
    ],
  };
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(
    value,
  );
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>'"]/g,
    (character) =>
      (
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          "'": "&#39;",
          '"': "&quot;",
        }) as Record<string, string>
      )[character],
  );
}
