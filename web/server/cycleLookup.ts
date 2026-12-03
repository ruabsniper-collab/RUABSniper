/** Share identical reads within one cycle; create a new lookup each cycle. */
export function createCycleLookup<T>() {
  const requests = new Map<string, Promise<T>>();
  return (key: string, load: () => Promise<T>): Promise<T> => {
    let request = requests.get(key);
    if (!request) {
      request = load();
      requests.set(key, request);
    }
    return request;
  };
}
