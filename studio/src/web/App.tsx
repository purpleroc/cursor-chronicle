import {
  BookOpen,
  Clock,
  Cpu,
  Database,
  FolderGit2,
  LayoutList,
  Settings,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { LlmProfilePublic } from "../shared/types";
import { api } from "./api";
import { AiStudioPage } from "./pages/AiStudioPage";
import { KnowledgePage } from "./pages/KnowledgePage";
import { OverviewPage } from "./pages/OverviewPage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SourcesPage } from "./pages/SourcesPage";
import { TimelinePage } from "./pages/TimelinePage";

type NavKey =
  | "overview"
  | "ai-hub"
  | "timeline"
  | "projects"
  | "knowledge"
  | "sources"
  | "settings";

const NAV_ITEMS: Array<{ id: NavKey; label: string; icon: typeof Clock }> = [
  { id: "overview", label: "成果总览目录", icon: LayoutList },
  { id: "ai-hub", label: "AI 产出与记忆中心", icon: Sparkles },
  { id: "timeline", label: "工程会话管理", icon: Clock },
  { id: "projects", label: "工程归并管理", icon: FolderGit2 },
  { id: "knowledge", label: "内化知识库", icon: BookOpen },
  { id: "sources", label: "多源目录管理", icon: Database },
  { id: "settings", label: "LLM 与 MCP 设置", icon: Settings },
];

export function App() {
  const [nav, setNav] = useState<NavKey>("overview");
  const [focusProjectId, setFocusProjectId] = useState<number | null>(null);
  const [profiles, setProfiles] = useState<LlmProfilePublic[]>([]);
  const [switchingProfile, setSwitchingProfile] = useState(false);

  useEffect(() => {
    void api
      .getSettings()
      .then((res) => setProfiles(res.profiles))
      .catch(() => {});
  }, []);

  const activeProfile = profiles.find((p) => p.isActive) ?? null;

  const handleQuickSwitchProfile = async (profileId: string) => {
    if (!profileId || profileId === activeProfile?.id) return;
    setSwitchingProfile(true);
    try {
      const res = await api.activateLlmProfile(profileId);
      setProfiles(res.profiles);
    } finally {
      setSwitchingProfile(false);
    }
  };

  const openProjectTimeline = (projectId: number) => {
    setFocusProjectId(projectId);
    setNav("timeline");
  };

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r border-slate-800/80 bg-slate-900/70 px-3 py-5">
        <div className="px-2.5 pb-5">
          <div className="text-sm font-bold tracking-tight text-white">
            Chronicle Studio
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            多源 AI 会话与工程记忆引擎
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = nav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setNav(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                  active
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-300 hover:bg-slate-800 hover:text-white"
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Quick LLM Profile Switcher */}
        <div className="mb-2.5 rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 text-[11px]">
          <div className="mb-1.5 flex items-center justify-between text-slate-400">
            <span className="inline-flex items-center gap-1 font-medium text-slate-300">
              <Cpu className="h-3 w-3 text-indigo-400" />
              当前模型凭证
            </span>
            <button
              type="button"
              onClick={() => setNav("settings")}
              className="text-[10px] text-indigo-400 hover:text-indigo-300"
            >
              管理
            </button>
          </div>
          {profiles.length > 0 ? (
            <>
              <select
                disabled={switchingProfile}
                value={activeProfile?.id ?? ""}
                onChange={(e) => void handleQuickSwitchProfile(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {activeProfile && (
                <div className="mt-1 truncate font-mono text-[10px] text-slate-500">
                  {activeProfile.fastModel}
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => setNav("settings")}
              className="w-full rounded border border-dashed border-slate-700 py-1 text-center text-[11px] text-slate-400 hover:border-indigo-500 hover:text-indigo-300"
            >
              + 配置首个模型凭证
            </button>
          )}
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-[11px] text-slate-400">
          <div className="font-medium text-slate-300">只读事实层</div>
          <p className="mt-1 leading-relaxed">
            仅在本地 <code className="text-slate-300">127.0.0.1</code> 运行，绝不修改原始 Cursor / Codex 会话文件。
          </p>
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-w-0 flex-1 px-6 py-6">
        <div className="mx-auto max-w-[1440px]">
          <header className="mb-5 flex items-center justify-between">
            <div>
              <h1 className="text-xl font-semibold text-white">
                {NAV_ITEMS.find((i) => i.id === nav)?.label}
              </h1>
            </div>
          </header>

          {nav === "overview" && (
            <OverviewPage
              onOpenProjectTimeline={openProjectTimeline}
              onOpenKnowledge={() => setNav("knowledge")}
            />
          )}
          {nav === "ai-hub" && (
            <AiStudioPage
              onOpenKnowledge={() => setNav("knowledge")}
              onOpenTimeline={() => setNav("timeline")}
              onOpenOverview={() => setNav("overview")}
            />
          )}
          {nav === "timeline" && (
            <TimelinePage
              initialProjectId={focusProjectId}
              onClearInitialProject={() => setFocusProjectId(null)}
            />
          )}
          {nav === "projects" && (
            <ProjectsPage onOpenProjectTimeline={openProjectTimeline} />
          )}
          {nav === "knowledge" && <KnowledgePage />}
          {nav === "sources" && <SourcesPage />}
          {nav === "settings" && (
            <SettingsPage profiles={profiles} onProfilesChange={setProfiles} />
          )}
        </div>
      </main>
    </div>
  );
}
