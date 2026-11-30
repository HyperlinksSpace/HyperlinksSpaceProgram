import {
  createContext,
  useContext,
  type ReactNode,
} from "react";
import {
  readRememberedTonWallets,
  type RememberedTonWallet,
} from "./rememberedTonWallets";

export type TonConnectTransactionRequest = {
  validUntil: number;
  network: string;
  messages: Array<{
    address: string;
    amount: string;
    payload?: string;
    stateInit?: string;
  }>;
};

export type TonConnectSendTransactionResult = {
  boc: string;
};

export type TonConnectSession = {
  ready: boolean;
  connected: boolean;
  address: string | null;
  /** Friendly bounceable address for copy / display when available. */
  friendlyAddress: string | null;
  walletName: string | null;
  /** Wallet app icon (TonConnect wallet info), if any. */
  walletImageUrl: string | null;
  rememberedWallets: RememberedTonWallet[];
  refreshRememberedWallets: () => void;
  openConnectModal: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** Opens the connected wallet for confirmation; resolves with signed BOC on success. */
  sendTransaction: (request: TonConnectTransactionRequest) => Promise<TonConnectSendTransactionResult>;
};

const EMPTY_SESSION: TonConnectSession = {
  ready: false,
  connected: false,
  address: null,
  friendlyAddress: null,
  walletName: null,
  walletImageUrl: null,
  rememberedWallets: [],
  refreshRememberedWallets: () => {},
  openConnectModal: async () => {},
  disconnect: async () => {},
  sendTransaction: async () => ({ boc: "" }),
};

const TonConnectSessionContext = createContext<TonConnectSession>(EMPTY_SESSION);

export function useTonConnectSession(): TonConnectSession {
  return useContext(TonConnectSessionContext);
}

type Props = { children: ReactNode };

export function TonConnectProvider({ children }: Props) {
  return (
    <TonConnectSessionContext.Provider
      value={{
        ...EMPTY_SESSION,
        rememberedWallets: readRememberedTonWallets(),
      }}
    >
      {children}
    </TonConnectSessionContext.Provider>
  );
}
