/**
 * Stand-in for a namespace whose builder failed. It lists one method, so the
 * namespace stays in the description of the API and the code gets a clear
 * error. A direct call of any other method name by the host gets the same
 * error. The text names no host detail: the cause goes to the host log only.
 */

const standIns = new WeakSet<object>();

/** True for a value made by {@link buildUnavailableNamespace}. */
export function isUnavailableNamespace(value: unknown): boolean {
  return typeof value === 'object' && value !== null && standIns.has(value);
}

export function buildUnavailableNamespace(name: string): {
  unavailable: () => never;
} {
  const fail = (): never => {
    throw new Error(
      `ptah.${name} is unavailable: the namespace could not start. Other ptah namespaces are still available.`,
    );
  };
  const target = { unavailable: fail };
  const standIn = new Proxy(target, {
    get: (object, property) => {
      if (typeof property === 'symbol') return Reflect.get(object, property);
      if (property === 'then' || property === 'toJSON') return undefined;
      return property in object ? Reflect.get(object, property) : fail;
    },
  });
  standIns.add(standIn);
  return standIn;
}
