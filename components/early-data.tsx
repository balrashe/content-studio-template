import {EARLY_DATA_SCRIPT} from '@/lib/early-data';
/** A constant script, nothing user-supplied in it (lib/early-data.ts). It starts your own data request at HTML parse time. */
export function EarlyData(){return <script dangerouslySetInnerHTML={{__html:EARLY_DATA_SCRIPT}}/>;}
