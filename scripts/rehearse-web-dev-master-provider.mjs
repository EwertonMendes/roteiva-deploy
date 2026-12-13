import { runProviderDevRehearsal, reportSafeDevRehearsalFailure } from './rehearse-web-dev-provider-open-pr.mjs';

runProviderDevRehearsal('reviewed-master-dev').catch(reportSafeDevRehearsalFailure);
