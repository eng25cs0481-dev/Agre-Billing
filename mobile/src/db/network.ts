import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';

/** Determine whether the mobile device currently has usable network connectivity. */
export async function isDeviceOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

/** Subscribe to connectivity changes; returns an unsubscribe function. */
export function subscribeToConnectivity(onChange: (online: boolean) => void): () => void {
  return NetInfo.addEventListener((state: NetInfoState) => {
    onChange(Boolean(state.isConnected && state.isInternetReachable !== false));
  });
}
