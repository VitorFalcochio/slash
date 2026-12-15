// API exposta pelo preload do Electron (electron/preload.cjs).
interface SlashAppInfo {
  version: string;
  dataDir: string;
  /** De onde veio o local dos dados: variável SLASH_DATA_DIR, Configurações ou padrão. */
  dataDirSource: "env" | "config" | "default";
  defaultDataDir: string;
}

interface SlashDataStats {
  pages: number;
  pagesBytes: number;
  files: number;
  filesBytes: number;
  cacheBytes: number;
  dataBytes: number;
}

interface SlashBridge {
  dataDir: string;
  platform: NodeJS.Platform;
  storage: {
    get: (name: string) => Promise<string | null>;
    set: (name: string, value: string) => Promise<void>;
    remove: (name: string) => Promise<void>;
  };
  saveFile: (name: string, data: ArrayBuffer) => Promise<string>;
  setTheme: (theme: "light" | "dark") => void;
  versions: { electron: string; chrome: string; node: string };
  info: () => Promise<SlashAppInfo>;
  data: {
    stats: () => Promise<SlashDataStats>;
    openFolder: () => Promise<string>;
    chooseFolder: (title: string) => Promise<string | null>;
    inspect: (dir: string) => Promise<{ hasData: boolean; isCurrent: boolean; insideCurrent: boolean }>;
    /** "copy" copia os dados atuais para a pasta; "use" passa a usar os dados que já estão nela. Reinicia o app. */
    change: (dir: string, mode: "copy" | "use") => Promise<void>;
    /** Pede uma pasta e cria nela uma cópia dos dados. Devolve o caminho do backup (ou null se cancelado). */
    backup: () => Promise<string | null>;
    openBackup: (dir: string) => Promise<string | null>;
  };
  updates: {
    getStatus: () => Promise<SlashUpdateStatus>;
    /** Procura agora (botão em Configurações → Sobre). */
    check: () => Promise<SlashUpdateStatus>;
    /** Fecha o app, instala a versão baixada e abre de novo. */
    install: () => Promise<boolean>;
    /** Avisa a cada mudança; devolve a função que para de ouvir. */
    onStatus: (callback: (status: SlashUpdateStatus) => void) => () => void;
  };
  /** Slash Connect: API local somente leitura para agentes de IA (electron/connect/). */
  connect: {
    status: () => Promise<SlashConnectStatus>;
    setEnabled: (enabled: boolean) => Promise<SlashConnectStatus>;
    getToken: () => Promise<string>;
    /** Gera um token novo; o anterior para de funcionar na hora. */
    regenerateToken: () => Promise<string>;
  };
  setSpellcheck: (enabled: boolean) => void;
}

interface SlashConnectStatus {
  enabled: boolean;
  running: boolean;
  host: string;
  port: number;
  url: string;
  mcpUrl: string;
  /** Motivo de não estar rodando (ex.: porta ocupada). */
  error: string | null;
  startedAt: number | null;
  requests: number;
  lastRequestAt: number | null;
  /** O token está cifrado pelo sistema (DPAPI no Windows). */
  tokenEncrypted: boolean;
}

/** Estado da atualização automática (electron/updater.cjs). */
interface SlashUpdateStatus {
  state: "idle" | "checking" | "available" | "downloading" | "downloaded" | "not-available" | "error" | "disabled";
  version?: string;
  percent?: number;
  message?: string;
}

interface Window {
  slash?: SlashBridge;
}
