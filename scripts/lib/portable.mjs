/** Namen, die erst durch Benutzung entstehen. Keiner davon darf im portablen Paket stecken. */
const USER_DATA = [
  /^data$/i,
  /^logs$/i,
  /\.(db|db-wal|db-shm|sqlite|log)$/i,
  /^overlay-pairings\.json$/i,
  /^location\.txt$/i,
  /\.factory-reset$/i,
];

export const isUserData = (name) => USER_DATA.some((pattern) => pattern.test(name));

export const userDataIn = (relativePaths) => relativePaths.filter((entry) => entry.split(/[\\/]/).some(isUserData));
