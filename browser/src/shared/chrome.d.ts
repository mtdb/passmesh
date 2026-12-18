// Only the Chrome extension APIs the spike uses. Replacing this file with
// @types/chrome is a dependency decision for M1.

declare namespace chrome {
  namespace runtime {
    const id: string;
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
    interface MessageSender {
      id?: string;
      url?: string;
      origin?: string;
      tab?: tabs.Tab;
      frameId?: number;
      documentId?: string;
      documentLifecycle?: string;
    }
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  }
  namespace storage {
    namespace session {
      function get(keys?: string | string[]): Promise<Record<string, unknown>>;
      function set(items: Record<string, unknown>): Promise<void>;
      function remove(keys: string | string[]): Promise<void>;
      function clear(): Promise<void>;
      function setAccessLevel(options: {
        accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS';
      }): Promise<void>;
    }
    namespace local {
      function get(keys?: string | string[]): Promise<Record<string, unknown>>;
      function set(items: Record<string, unknown>): Promise<void>;
      function remove(keys: string | string[]): Promise<void>;
      function setAccessLevel(options: {
        accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS';
      }): Promise<void>;
    }
  }
  namespace permissions {
    function contains(permissions: { origins?: string[] }): Promise<boolean>;
    function request(permissions: { origins?: string[] }): Promise<boolean>;
    function remove(permissions: { origins?: string[] }): Promise<boolean>;
    const onRemoved: { addListener(callback: (permissions: { origins?: string[] }) => void): void };
  }
  namespace scripting {
    function registerContentScripts(
      scripts: Array<{
        id: string;
        matches: string[];
        js: string[];
        allFrames?: boolean;
        runAt?: 'document_idle';
        persistAcrossSessions?: boolean;
      }>,
    ): Promise<void>;
    function unregisterContentScripts(filter?: { ids?: string[] }): Promise<void>;
  }
  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      windowId: number;
    }
    function sendMessage(
      tabId: number,
      message: unknown,
      options?: { frameId?: number; documentId?: string },
    ): Promise<unknown>;
    function query(queryInfo: { active: boolean; currentWindow: boolean }): Promise<Tab[]>;
  }
  namespace action {
    function openPopup(options?: { windowId?: number }): Promise<void>;
  }
}
