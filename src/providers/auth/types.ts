/** Public account shapes shared by the web gate, settings and login page. */

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  emailVerified?: boolean;
};

/** The only account data persisted locally. Tokens and codes never go here. */
export type CachedAccount = {
  ownerId: string;
  name: string;
  email: string;
};

export type AuthConfig = {
  challengeRequired: boolean;
  siteKey: string | null;
  action: string;
};

export type OtpRequestResult = {
  status: 'accepted';
};

export type SessionInfo = {
  id: string;
  createdAt: string | Date;
  updatedAt: string | Date;
  expiresAt: string | Date;
  ipAddress: string | null;
  userAgent: string | null;
};

export type SessionsResult = {
  currentSessionId: string;
  sessions: SessionInfo[];
};
