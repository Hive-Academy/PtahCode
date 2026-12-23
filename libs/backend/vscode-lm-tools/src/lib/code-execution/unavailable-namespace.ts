/**
 * Stand-in for a namespace whose builder failed. It is an object literal with
 * one method, so the namespace stays listed in the description of the API and
 * the code gets a clear error. The text names no host detail: the cause goes
 * to the host log only.
 */
export function buildUnavailableNamespace(name: string): {
  unavailable: () => never;
} {
  return {
    unavailable: (): never => {
      throw new Error(
        `ptah.${name} is unavailable: the namespace could not start. Other ptah namespaces are still available.`,
      );
    },
  };
}
