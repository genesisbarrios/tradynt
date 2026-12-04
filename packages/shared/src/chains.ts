// Network constants. Every value here was checked against a live source on 2026-12-04
// (comment says where). Anything not yet verified on-chain is marked TODO(verify).

export const HEDERA_TESTNET = {
  network: "testnet",
  mirrorNode: "https://testnet.mirrornode.hedera.com",
  hashscan: "https://hashscan.io/testnet",
  // SaucerSwap testnet REST (no API key needed per current docs; confirmed responding).
  saucerApi: "https://test-api.saucerswap.finance",
  // SaucerSwap docs "Contract Deployments" page. TODO(verify): confirm with a real swap in the spike.
  saucerV2SwapRouter: "0.0.1414040",
  saucerV2Quoter: undefined as string | undefined,
  tokens: {
    // From test-api /v2/pools: pool #1 HBAR(WHBAR 0.0.15058) / SAUCE 0.0.1183558, fee 3000.
    WHBAR: { id: "0.0.15058", decimals: 8 },
    SAUCE: { id: "0.0.1183558", decimals: 6 },
    USDC: { id: "0.0.5449", decimals: 6 },
  },
} as const;

export const HEDERA_MAINNET_DATA = {
  // Read-only: live prices and hourly candles for indicators (decision D1).
  // IDs from api.saucerswap.finance /v2/pools (pool 2 = SAUCE/HBAR, fee 3000).
  saucerApi: "https://api.saucerswap.finance",
  tokens: {
    WHBAR: { id: "0.0.1456986", decimals: 8 },
    SAUCE: { id: "0.0.731861", decimals: 6 },
  },
} as const;

export const SEPOLIA = {
  chainId: 11155111,
  explorer: "https://sepolia.etherscan.io",
  tokens: {
    WETH: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
    // Circle's Sepolia USDC (linked from the ENSv2 readiness docs).
    USDC: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  },
  uniswap: {
    api: "https://trade-api.gateway.uniswap.org/v1",
    // developers.uniswap.org supported-chains table: Universal Router 2.1.2 on Sepolia.
    universalRouter: "0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3",
  },
  // docs.ens.domains/learn/deployments (contracts-v2 commit 07e55a05).
  ensV2: {
    rootRegistry: "0xb458d6a3a77919449d03e7a6903c26827c1ec43f",
    ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
    ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
    verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
    permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
    userRegistryImpl: "0x9bd8a88719068d09ecee662f36c0e3856708366a",
    universalResolverV2: "0x24e1d8e068620b647ca097f961a61055f4f42d72",
    mockUSDC: "0x240b0316df57887dbbe58b586508b19e633a14aa",
  },
} as const;

export const POLYMARKET = {
  // Read-only market discovery and prices. Execution is on Polygon and is NOT used.
  gammaApi: "https://gamma-api.polymarket.com",
} as const;
