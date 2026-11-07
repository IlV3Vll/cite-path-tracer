import { create } from "zustand";
import { persist, createJSONStorage, type StateStorage } from "zustand/middleware";
import type { TrailSession, TrailNode } from "../types";

interface TrailState {
  currentSession: TrailSession;
  visitPaper: (paperId: string, referredFrom?: string) => void;
  appendMessage: (
    role: "user" | "assistant",
    content: string,
    referencedChunks?: string[]
  ) => void;
  resetSession: () => void;
}

const createNewSession = (): TrailSession => ({
  sessionId: `trail_${Date.now()}`,
  title: "New Exploration Session",
  activePaperId: "",
  trailNodes: [],
  messages: [],
});

// 1. chrome.storage.local을 Zustand용 StateStorage 규격에 맞추는 어댑터
const chromeStorageAdapter: StateStorage = {
  getItem: async (name: string): Promise<string | null> => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      return localStorage.getItem(name); // 로컬 개발 환경(Vite 등 브라우저 탭) 대비용 fallback
    }
    const result = await chrome.storage.local.get(name);
    const value = result[name];

    return typeof value === "string" ? value : null;
  },
  setItem: async (name: string, value: string): Promise<void> => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      localStorage.setItem(name, value);
      return;
    }
    await chrome.storage.local.set({ [name]: value });
  },
  removeItem: async (name: string): Promise<void> => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      localStorage.removeItem(name);
      return;
    }
    await chrome.storage.local.remove(name);
  },
};

export const useTrailStore = create<TrailState>()(
  persist(
    (set) => ({
      currentSession: createNewSession(),

      visitPaper: (paperId, referredFrom) => {
        set((state) => {
          const { trailNodes } = state.currentSession;
          const exists = trailNodes.some((node) => node.paperId === paperId);
          const updatedNodes: TrailNode[] = exists
            ? trailNodes
            : [...trailNodes, { paperId, visitedAt: Date.now(), referredFrom }];

          return {
            currentSession: {
              ...state.currentSession,
              activePaperId: paperId,
              trailNodes: updatedNodes,
            },
          };
        });
      },

      appendMessage: (role, content, referencedChunks) => {
        set((state) => ({
          currentSession: {
            ...state.currentSession,
            messages: [
              ...state.currentSession.messages,
              { role, content, referencedChunks },
            ],
          },
        }));
      },

      resetSession: () => set({ currentSession: createNewSession() }),
    }),
    {
      name: "trail-session-storage",
      // 2. storage 옵션에 chromeStorageAdapter 지정
      storage: createJSONStorage(() => chromeStorageAdapter),
    }
  )
);