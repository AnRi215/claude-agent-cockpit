import type { AgentMeta } from "../../../shared/protocol";
import { agentRuntimeMs, formatDuration } from "../format";
import { isActiveStatus } from "../layout";
import { useTick } from "../ticker";

type RuntimeAgent = Pick<AgentMeta, "startedAt" | "endedAt" | "lastActivityAt" | "status">;

function Live({ agent, offset }: { agent: RuntimeAgent; offset: number }) {
  useTick();
  return <>{formatDuration(agentRuntimeMs(agent, Date.now() + offset))}</>;
}

export function Runtime({ agent, offset }: { agent: RuntimeAgent; offset: number }) {
  if (agent.status === "running" || agent.status === "waiting") return <Live agent={agent} offset={offset} />;
  if (isActiveStatus(agent.status)) return <>{formatDuration(agentRuntimeMs(agent, Date.now() + offset))}</>;
  return <>{formatDuration(agentRuntimeMs(agent, 0))}</>;
}
