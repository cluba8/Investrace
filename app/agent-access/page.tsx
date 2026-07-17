import { AgentAccessClient } from "./agent-access-client";

export default async function AgentAccessPage({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const { code = "" } = await searchParams;
  return <AgentAccessClient initialCode={code} />;
}
