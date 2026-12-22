import { createContext, type ReactNode, useContext } from 'react';

import { notify } from './notify';

type ConnectionGateValue = {
  requestConnection: (action: string) => void;
};

function requestConnection(action: string) {
  notify.info('Not connected to Gantry', {
    id: 'not-connected',
    description: `${action} wasn't sent. Your draft is kept.`,
  });
}

const value: ConnectionGateValue = { requestConnection };
const ConnectionGateContext = createContext<ConnectionGateValue | null>(null);

export function ConnectionGateProvider({ children }: { children: ReactNode }) {
  return (
    <ConnectionGateContext value={value}>{children}</ConnectionGateContext>
  );
}

export function useConnectionGate() {
  const gate = useContext(ConnectionGateContext);

  if (!gate) {
    throw new Error(
      'useConnectionGate must be used inside ConnectionGateProvider',
    );
  }

  return gate;
}
