// Checks the service-account JWT is a valid RS256 token (verified with the matching public key).
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { signJwt } from '../src/firestore.js';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const jwt = await signJwt({ client_email: 'sa@dictask-hr.iam.gserviceaccount.com', private_key: pem }, 1000);
const [h, c, s] = jwt.split('.');
const claim = JSON.parse(Buffer.from(c, 'base64url'));
const good = verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url'));
console.log(good && claim.iss.startsWith('sa@') && claim.exp === 4600 && claim.scope.endsWith('/datastore') ? 'jwt ok' : 'jwt FAIL');
