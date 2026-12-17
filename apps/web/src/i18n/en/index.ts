/** Every English string, loaded as its own chunk. Later groups override earlier ones, as before the split. */
import { enBlueprints } from './blueprints';
import { enCerts } from './certs';
import { enCommon } from './common';
import { enCompute } from './compute';
import { enCustomErrors } from './custom-errors';
import { enRuleSettings } from './rule-settings';
import { enPageRules } from './page-rules';
import { enAccountWaf } from './account-waf';
import { enCachePerformance } from './cache-performance';
import { enObservatory } from './observatory';
import { enWebAnalytics } from './web-analytics';
import { enTurnstile } from './turnstile';
import { enRegistrar } from './registrar';
import { enAlerts } from './alerts';
import { enBilling } from './billing';
import { enUsage } from './usage';
import { enCfAudit } from './cf-audit';
import { enMembers } from './members';
import { enHttpBreakdown } from './http-breakdown';
import { enJobs } from './jobs';
import { enDns } from './dns';
import { enFirewall } from './firewall';
import { enLists } from './lists';
import { enRedirects } from './redirects';
import { enNetwork } from './network';
import { enRules } from './rules';
import { enSecurity } from './security';
import { enForm } from './form';
import { enShield } from './shield';
import { enSnippets } from './snippets';
import { enStorage } from './storage';
import { enUx } from './ux';
import { enV1 } from './v1';
import { enV2 } from './v2';
import { enV3 } from './v3';
import { enV4 } from './v4';

export default {
  ...enCommon, ...enV1, ...enV2, ...enV3, ...enV4,
  ...enBlueprints, ...enCerts, ...enDns, ...enFirewall, ...enLists, ...enRedirects, ...enCompute, ...enCustomErrors, ...enRuleSettings, ...enPageRules, ...enAccountWaf, ...enCachePerformance, ...enObservatory, ...enWebAnalytics, ...enMembers, ...enBilling, ...enUsage, ...enTurnstile, ...enCfAudit, ...enRegistrar, ...enAlerts, ...enHttpBreakdown, ...enJobs, ...enNetwork, ...enRules, ...enSecurity, ...enShield, ...enSnippets, ...enForm, ...enStorage, ...enUx,
};
