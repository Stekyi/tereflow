export interface AgentStatus { enabled: boolean; signed_in: boolean; tier?: string | null; tier_expires_at?: string | null; allowed: boolean; left_today: number; daily_cap: number }
export interface AgentLink { label: string; url: string }
export interface AgentState { countries?: string[]; origin?: string | null; dest?: string | null; hs6?: string | null; route?: string }
export interface AgentReply {
  answer: string; mode: 'model' | 'template' | 'refusal'; route: string; links: AgentLink[]; state: AgentState; note: string | null; left_today: number;
}
export interface AgentSettings {
  enabled: boolean; provider: 'workers_ai' | 'openai_compatible'; model: string; base_url: string;
  daily_user_cap: number; daily_global_cap: number; max_output_tokens: number; has_token: boolean; token_hint: string | null; embedding_model: string;
}
export interface AgentStats {
  today: number; corridors: number; corridors_at: string | null; chunks: Record<string, number>; by_day: { day: string; n: number }[];
  recent: { at: string; route: string; status: string; model: string | null; ms: number; question: string; note: string | null }[];
}
