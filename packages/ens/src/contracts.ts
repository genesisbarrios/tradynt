import { parseAbi } from "viem";

// ENSv2 contracts on Sepolia (ABIs from the verified sources on Sourcify; addresses in @tradynt/shared).

export const ETH_REGISTRAR_ABI = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);

export const VERIFIABLE_FACTORY_ABI = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
  "event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)",
]);

export const PERMISSIONED_REGISTRY_ABI = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function findTokenId(string label) view returns (uint256)",
  "function getOwner(uint256 anyId) view returns (address)",
  "function getExpiry(uint256 anyId) view returns (uint64)",
  "function getResolver(string label) view returns (address)",
  "function getSubregistry(string label) view returns (address)",
  "function setParent(address parent, string label)",
  "function getParent() view returns (address, string)",
]);

export const PERMISSIONED_RESOLVER_ABI = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function revokeRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "function roles(uint256 resource, address account) view returns (uint256)",
  "function multicall(bytes[] calls) returns (bytes[])",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
  "error EACCannotGrantRoles(uint256 resource, uint256 roleBitmap, address account)",
]);

export const UNIVERSAL_RESOLVER_ABI = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
  "function findResolver(bytes name) view returns (address resolver, bytes32 node, uint256 offset)",
]);

/** ENSIP-5 / ENSIP-9 profile reads, called through the Universal Resolver. */
export const PROFILE_ABI = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node) view returns (address)",
]);

export const MOCK_USDC_ABI = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);

/** Role bits (ENSv2 EnhancedAccessControl). Admin roles are the same bit shifted left by 128. */
const admin = (r: bigint) => r << 128n;

export const RESOLVER_ROLES = {
  SET_ADDRESS: 1n << 0n,
  SET_TEXT: 1n << 4n,
  SET_CONTENTHASH: 1n << 8n,
  SET_ABI: 1n << 12n,
  SET_INTERFACE: 1n << 16n,
  SET_NAME: 1n << 20n,
  SET_DATA: 1n << 24n,
  LINK: 1n << 28n,
  UPGRADE: 1n << 124n,
} as const;

export const REGISTRY_ROLES = {
  REGISTRAR: 1n << 0n,
  REGISTER_RESERVED: 1n << 4n,
  SET_PARENT: 1n << 8n,
  UNREGISTER: 1n << 12n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER_ADMIN: (1n << 28n) << 128n,
  SET_URI: 1n << 36n,
  UPGRADE: 1n << 124n,
} as const;

const withAdmins = (...roles: bigint[]) => roles.reduce((m, r) => m | r | admin(r), 0n);

/** Everything the owner needs on a resolver it controls: write records, grant per-key setters, upgrade. */
export const RESOLVER_OWNER_ROLES = withAdmins(
  RESOLVER_ROLES.SET_ADDRESS, RESOLVER_ROLES.SET_TEXT, RESOLVER_ROLES.SET_CONTENTHASH,
  RESOLVER_ROLES.SET_NAME, RESOLVER_ROLES.SET_DATA, RESOLVER_ROLES.UPGRADE,
);

/** Owner roles on the tradynt.eth subname registry. */
export const REGISTRY_OWNER_ROLES = withAdmins(
  REGISTRY_ROLES.REGISTRAR, REGISTRY_ROLES.REGISTER_RESERVED, REGISTRY_ROLES.SET_PARENT, REGISTRY_ROLES.UNREGISTER,
  REGISTRY_ROLES.RENEW, REGISTRY_ROLES.SET_SUBREGISTRY, REGISTRY_ROLES.SET_RESOLVER, REGISTRY_ROLES.SET_URI, REGISTRY_ROLES.UPGRADE,
) | REGISTRY_ROLES.CAN_TRANSFER_ADMIN;

/** Roles the owner keeps on each agent subname token. */
export const SUBNAME_OWNER_ROLES = withAdmins(
  REGISTRY_ROLES.SET_RESOLVER, REGISTRY_ROLES.SET_SUBREGISTRY, REGISTRY_ROLES.RENEW, REGISTRY_ROLES.UNREGISTER,
) | REGISTRY_ROLES.CAN_TRANSFER_ADMIN;
