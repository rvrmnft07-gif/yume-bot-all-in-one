import 'dotenv/config';
import crypto from 'node:crypto';
import { REST, Routes } from 'discord.js';
import express from 'express';
import session from 'express-session';

const app = express();
const PORT = Number(process.env.PORT || 3001);
const SESSION_COOKIE_NAME = 'yume.discord.sid';
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const DISCORD_TOKEN_URL = 'https://discord.com/api/oauth2/token';
const DISCORD_REVOKE_URL = 'https://discord.com/api/oauth2/token/revoke';
const isProduction = process.env.NODE_ENV === 'production';

const requiredEnv = [
  'SESSION_SECRET',
  'DISCORD_CLIENT_ID',
  'DISCORD_CLIENT_SECRET',
  'DISCORD_REDIRECT_URI',
];
const missingEnv = requiredEnv.filter((key) => !process.env[key]);
if (missingEnv.length) {
  throw new Error(`Missing required environment variables: ${missingEnv.join(', ')}`);
}
if (process.env.SESSION_SECRET.length < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 characters');
}

if (isProduction) {
  // Set this to the number of trusted proxies in front of Express.
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));
}

app.disable('x-powered-by');
app.use(session({
  name: SESSION_COOKIE_NAME,
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE_MS,
    path: '/',
  },
}));

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

function destroySession(req) {
  return new Promise((resolve) => {
    if (!req.session) return resolve();
    req.session.destroy(() => resolve());
  });
}

function getAvatarUrl(user) {
  if (user.avatar) {
    const extension = user.avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${encodeURIComponent(user.id)}/${encodeURIComponent(user.avatar)}.${extension}?size=256`;
  }
  const defaultAvatarIndex = Number(BigInt(user.id) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${defaultAvatarIndex}.png`;
}

async function exchangeCodeForToken(code) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: process.env.DISCORD_REDIRECT_URI,
    client_id: process.env.DISCORD_CLIENT_ID,
    client_secret: process.env.DISCORD_CLIENT_SECRET,
  });
  const response = await fetch(DISCORD_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) throw new Error(`Discord token exchange failed (${response.status})`);
  return response.json();
}

async function fetchDiscordUser(accessToken) {
  const rest = new REST({ version: '10', authPrefix: 'Bearer' }).setToken(accessToken);
  return rest.get(Routes.user('@me'));
}

async function revokeDiscordToken(accessToken) {
  if (!accessToken) return;
  const body = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    client_secret: process.env.DISCORD_CLIENT_SECRET,
    token: accessToken,
    token_type_hint: 'access_token',
  });
  const response = await fetch(DISCORD_REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) throw new Error(`Discord token revocation failed (${response.status})`);
}

app.get('/', (req, res) => {
  if (!req.session.user) {
    return res.type('html').send('<main><h1>Discord OAuth2 Example</h1><a href="/auth/discord">Login with Discord</a></main>');
  }
  return res.redirect('/me');
});

app.get('/auth/discord', async (req, res, next) => {
  try {
    const state = crypto.randomBytes(32).toString('base64url');
    req.session.oauthState = state;
    await saveSession(req);

    const authorizeUrl = new URL(DISCORD_AUTHORIZE_URL);
    authorizeUrl.search = new URLSearchParams({
      response_type: 'code',
      client_id: process.env.DISCORD_CLIENT_ID,
      scope: 'identify',
      redirect_uri: process.env.DISCORD_REDIRECT_URI,
      state,
      prompt: 'consent',
    }).toString();
    return res.redirect(authorizeUrl.toString());
  } catch (error) {
    return next(error);
  }
});

app.get('/auth/discord/callback', async (req, res) => {
  const { code, state, error: discordError } = req.query;
  if (discordError) return res.status(401).send('Discord authorization was not approved.');
  if (typeof code !== 'string' || typeof state !== 'string' || typeof req.session.oauthState !== 'string') {
    return res.status(400).send('OAuth callback is missing required values. Start login again.');
  }

  const expectedState = req.session.oauthState;
  delete req.session.oauthState;
  const expected = Buffer.from(expectedState);
  const received = Buffer.from(state);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return res.status(400).send('OAuth state did not match. Start login again.');
  }

  let token;
  try {
    token = await exchangeCodeForToken(code);
    const discordUser = await fetchDiscordUser(token.access_token);
    const user = {
      id: discordUser.id,
      username: discordUser.username,
      globalName: discordUser.global_name || null,
      avatar: discordUser.avatar,
      avatarUrl: getAvatarUrl(discordUser),
    };

    await regenerateSession(req);
    req.session.user = user;
    req.session.discordAccessToken = token.access_token;
    req.session.discordTokenExpiresAt = Date.now() + (Number(token.expires_in) || 0) * 1000;
    await saveSession(req);
    return res.redirect('/me');
  } catch (error) {
    if (token?.access_token) await revokeDiscordToken(token.access_token).catch(() => {});
    console.error('[DISCORD OAUTH CALLBACK]', error.message);
    return res.status(502).send('Discord login failed. Please try again.');
  }
});

app.get('/me', (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'not_authenticated' });
  return res.json({ user: req.session.user });
});

// POST avoids making logout an action that can be triggered by a simple cross-site link.
app.post('/logout', async (req, res) => {
  const accessToken = req.session?.discordAccessToken;
  try {
    await revokeDiscordToken(accessToken);
  } catch (error) {
    console.warn('[DISCORD OAUTH LOGOUT]', error.message);
  } finally {
    await destroySession(req);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
    });
  }
  return res.redirect('/');
});

app.use((error, req, res, next) => {
  console.error('[EXPRESS]', error.message);
  if (res.headersSent) return next(error);
  return res.status(500).send('An unexpected server error occurred.');
});

app.listen(PORT, () => {
  console.log(`Discord OAuth2 example listening on http://localhost:${PORT}`);
});
