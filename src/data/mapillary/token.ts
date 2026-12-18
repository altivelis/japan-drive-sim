export const validToken = (token: string) => /^MLY\|[^\s|]+\|[^\s|]+$/.test(token);
