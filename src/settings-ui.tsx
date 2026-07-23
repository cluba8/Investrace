"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type LlmSettings } from "./lib/api";

type FormState = {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  clearApiKey: boolean;
  timeoutMs: number;
};

export function SettingsPage() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["llm-settings"],
    queryFn: api.llmSettings,
  });
  const [form, setForm] = useState<FormState>({
    provider: "OpenAI-compatible",
    baseUrl: "",
    model: "",
    apiKey: "",
    clearApiKey: false,
    timeoutMs: 30000,
  });
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!query.data) return;
    setForm({
      provider: query.data.provider,
      baseUrl: query.data.baseUrl,
      model: query.data.model,
      apiKey: "",
      clearApiKey: false,
      timeoutMs: query.data.timeoutMs,
    });
  }, [query.data]);

  const save = useMutation({
    mutationFn: () =>
      api.saveLlmSettings({
        ...form,
        apiKey: form.apiKey || undefined,
      }),
    onSuccess: async (result: LlmSettings) => {
      setNotice("LLM 设置已保存并立即生效");
      setForm((current) => ({
        ...current,
        apiKey: "",
        clearApiKey: false,
      }));
      client.setQueryData(["llm-settings"], result);
      await client.invalidateQueries({ queryKey: ["exposure-profiles"] });
    },
  });
  const test = useMutation({
    mutationFn: api.testLlmSettings,
    onSuccess: (result) =>
      setNotice(`连接成功：${result.provider} · ${result.model}`),
  });
  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setNotice("");
  };
  const invalid =
    !form.provider.trim() ||
    !form.baseUrl.trim() ||
    !form.model.trim() ||
    form.timeoutMs < 1000 ||
    form.timeoutMs > 120000;

  return (
    <main className="page narrow settings-page">
      <header className="page-title">
        <span>SETTINGS</span>
        <h1>设置</h1>
        <p>管理只保存在这台电脑上的服务连接与敏感凭据。</p>
      </header>
      <section className="sheet llm-settings-panel">
        <div className="settings-panel-head">
          <div>
            <p className="eyebrow">EXPOSURE CLASSIFICATION</p>
            <h2>LLM 主题与因子识别</h2>
            <p>
              支持 OpenAI-compatible Chat Completions 接口。API Key
              只写入本机配置文件，读取页面时不会返回明文。
            </p>
          </div>
          <span
            className={`smtp-status ${query.data?.configured ? "ready" : "missing"}`}
          >
            {query.isLoading
              ? "读取中"
              : query.data?.configured
                ? "已配置"
                : "未配置"}
          </span>
        </div>
        <div className="settings-form-grid">
          <label>
            <span>Provider 名称</span>
            <input
              value={form.provider}
              onChange={(event) => update("provider", event.target.value)}
              placeholder="OpenAI-compatible"
            />
          </label>
          <label>
            <span>模型</span>
            <input
              value={form.model}
              onChange={(event) => update("model", event.target.value)}
              placeholder="例如 gpt-5-mini"
              autoComplete="off"
            />
          </label>
          <label className="settings-wide">
            <span>Base URL</span>
            <input
              type="url"
              value={form.baseUrl}
              onChange={(event) => update("baseUrl", event.target.value)}
              placeholder="https://api.example.com/v1"
              autoComplete="off"
            />
          </label>
          <label className="settings-wide">
            <span>API Key</span>
            <input
              type="password"
              value={form.apiKey}
              onChange={(event) => update("apiKey", event.target.value)}
              placeholder={
                query.data?.apiKeyConfigured
                  ? "已保存；留空则保持不变"
                  : "没有鉴权可留空"
              }
              autoComplete="new-password"
            />
          </label>
          <label>
            <span>请求超时（毫秒）</span>
            <input
              type="number"
              min={1000}
              max={120000}
              step={1000}
              value={form.timeoutMs}
              onChange={(event) =>
                update("timeoutMs", Number(event.target.value))
              }
            />
          </label>
        </div>
        {query.data?.apiKeyConfigured && (
          <label className="settings-checkbox">
            <input
              type="checkbox"
              checked={form.clearApiKey}
              onChange={(event) => update("clearApiKey", event.target.checked)}
            />
            <span>清除已经保存的 API Key</span>
          </label>
        )}
        <div className="settings-privacy-note">
          调用主题与因子识别时，只发送 MarketCow
          提供的证券事实和材料摘要，不发送持仓数量、金额、券商账户或投资决策内容。
        </div>
        {(save.error || test.error || query.error) && (
          <div className="form-error">
            {(save.error || test.error || query.error)?.message}
          </div>
        )}
        {notice && <div className="inline-message">{notice}</div>}
        <div className="settings-actions">
          <button
            type="button"
            className="secondary"
            disabled={!query.data?.configured || test.isPending}
            onClick={() => {
              if (
                window.confirm(
                  "测试会向当前 LLM Provider 发送一条不含投资数据的最小请求。确认继续？",
                )
              )
                test.mutate();
            }}
          >
            {test.isPending ? "正在测试" : "测试连接"}
          </button>
          <button
            type="button"
            className="primary"
            disabled={invalid || save.isPending || !query.data?.writable}
            onClick={() => {
              if (window.confirm("确认把 LLM 配置保存到这台电脑并立即启用？"))
                save.mutate();
            }}
          >
            {save.isPending ? "正在保存" : "保存设置"}
          </button>
        </div>
      </section>
    </main>
  );
}
