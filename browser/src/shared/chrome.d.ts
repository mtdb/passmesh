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
        callback: (message: unknown, sender: MessageSender, sendResponse: (response?: unknown) => void) => boolean | void,
      ): void;
    };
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
  }
  namespace action {
    function openPopup(options?: { windowId?: number }): Promise<void>;
  }
}
