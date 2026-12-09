/** Guards an answer that arrives later: it applies only if the same person is still signed in and no newer request began. */
export function createAnswerGuard(currentUser: () => number | string | null | undefined) {
  let counter = 0;
  return {
    /** Start a request; the returned check says whether its answer may still be used. */
    begin(): () => boolean {
      const mine = ++counter;
      const user = currentUser();
      return () => mine === counter && user != null && currentUser() === user;
    },
  };
}
