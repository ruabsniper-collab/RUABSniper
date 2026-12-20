// Only a positive health response suppresses backup polling. A cold start,
// timeout or unavailable health function must never silence notifications.
export async function shouldStandDown(read: () => PromiseLike<{data: unknown; error: unknown}>) {
  try {
    const {data,error} = await read();
    return !error && data === true;
  } catch {
    return false;
  }
}
