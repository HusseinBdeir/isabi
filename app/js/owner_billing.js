/* isabi-sync sha256:e06d73bd12d6e5580f2d3b32bd281dcf006ee751ab623561c454ce18f95ea510 */
(function(){"use strict";const SCOPE_MODULES=[{id:"core",title:"Core ERP Suite",costUsd:3e3},{id:"dashboards",title:"Dashboards",costUsd:900},{id:"statements",title:"CoA Statements",costUsd:750},{id:"ask",title:"Intelligence Pack",costUsd:450},{id:"attendance",title:"Attendance Kiosk",costUsd:600},{id:"pos",title:"POS Module",costUsd:700}];const SCOPE_SCALES=[{id:"1",label:"1 Company ($0)",addUsd:0},{id:"2",label:"2 to 4 Entities (+$500)",addUsd:500},{id:"3",label:"5+ Entities (+$1,400)",addUsd:1400}];const DISPLAY_CURRENCY_RATES={LBP:"89500",KWD:"3.26",SAR:"3.75"};const RAIL_LABELS={whish_transfer:"Whish Transfer",whish_pay:"Whish Pay",tap:"Tap Card",stripe:"Stripe Card"};const st={loading:false,loadedOnce:false,error:"",section:"invoices",filterStatus:"all",tenantFilter:"",searchQuery:"",summary:null,invoices:[],leads:[],retainers:[],gateways:[],tenants:[],inspectId:"",inspectDetail:null,inspectLoading:false,inspectError:"",rejectReason:"",confirmNote:"",voidReason:"",voidArmedAt:0,voidArmedInvId:"",retainerActionBusy:"",retainerCancelArmedAt:0,retainerCancelArmedId:"",issueOpen:false,issueBusy:false,issueErr:"",issueForm:null,retainerModalOpen:false,retainerBusy:false,retainerErr:"",retainerForm:null,feeModalOpen:false,feeBusy:false,feeErr:"",feePayment:null,feeUsdInput:"",feeNoteInput:"",clientsLoading:false,clientsLoadedOnce:false,clientsError:"",clientsList:[],clientsSearch:"",clientsBusySlug:""};function tr(str){if(window.MFG_I18N&&typeof window.MFG_I18N.t==="function"){return window.MFG_I18N.t(str)}return str}function esc(val){return String(val==null?"":val).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;")}const COMPOSED_LINK_HOSTS=["isabisystems.com","www.isabisystems.com","next.isabisystems.com"];const COMPOSED_ID_LIST=/^[a-z0-9_-]{1,32}(?:\.[a-z0-9_-]{1,32}){0,11}$/;const COMPOSED_LINK_KEYS={i:COMPOSED_ID_LIST,c:/^\d{1,3}$/,s:/^\d{1,3}$/,p:COMPOSED_ID_LIST,f:COMPOSED_ID_LIST,h:/^[a-z0-9_-]{1,32}$/,e:/^monthly$/};function leadComposedLink(notes){const text=String(notes==null?"":notes);const at=text.lastIndexOf("Link: ");if(at<0)return null;const raw=text.slice(at+6).split(/\s/)[0];if(!raw||raw.length>600)return null;let u;try{u=new URL(raw)}catch(_){return null}if(u.protocol!=="https:"||u.username||u.password||u.port)return null;if(COMPOSED_LINK_HOSTS.indexOf(u.hostname)<0)return null;if(u.pathname!=="/build"&&u.pathname!=="/build/")return null;const out=[];const seen={};let bad=false;u.searchParams.forEach((v,k)=>{if(!Object.prototype.hasOwnProperty.call(COMPOSED_LINK_KEYS,k))return;if(seen[k]||!COMPOSED_LINK_KEYS[k].test(v)){bad=true;return}seen[k]=true;out.push(k+"="+v)});if(bad||!seen.i)return null;const open="https://"+u.hostname+"/build?"+out.join("&");return{open,print:open+"&print=1"}}function fmtUsdMinor(minor){const n=Number(minor||0);const neg=n<0;const abs=Math.abs(Math.round(n));const whole=Math.floor(abs/100);const frac=String(abs%100).padStart(2,"0");return`${neg?"-$":"$"}${whole.toLocaleString("en-US")}.${frac}`}function parseUsdToMinor(raw){const clean=String(raw||"").replace(/[$,\s]/g,"").trim();if(!clean)return NaN;const m=/^(\d+)(?:\.(\d{1,2}))?$/.exec(clean);if(!m)return NaN;return Number(m[1])*100+Number((m[2]||"").padEnd(2,"0"))}function isOwnerAllowed(){if(window.MFG_ENTERPRISE&&typeof window.MFG_ENTERPRISE.canViewOwnerBilling==="function"){return Boolean(window.MFG_ENTERPRISE.canViewOwnerBilling())}return false}function sessionHeaders(){const headers={};try{const tok=window.localStorage.getItem("mfg_session_token")||window.sessionStorage.getItem("mfg_session_token")||"";if(tok)headers["X-ISABI-Session"]=tok}catch(_){}return headers}async function apiRequest(subPath,opts={},stepUpTitle=""){const method=String(opts.method||"GET").toUpperCase();const doFetch=async()=>{const headers={...sessionHeaders()};if(opts.body!==void 0)headers["Content-Type"]="application/json";const res=await fetch(`/app/api/owner_billing${subPath}`,{method,credentials:"same-origin",headers,body:opts.body!==void 0?JSON.stringify(opts.body):void 0});const ct=res.headers.get("Content-Type")||"";let data=null;if(ct.includes("application/json")){try{data=await res.json()}catch(_){}}return{res,data}};let attempt=await doFetch();if(attempt.res.status===403&&attempt.data&&(attempt.data.stepUpRequired||attempt.data.code==="step_up_required")&&window.MFG_STEP_UP&&typeof window.MFG_STEP_UP.request==="function"){const su=await window.MFG_STEP_UP.request({title:stepUpTitle||tr("Owner Authenticator Verification"),detail:tr("Confirm this billing action with Owner Step-Up.")});if(su&&su.ok){attempt=await doFetch()}}if(!attempt.res.ok||attempt.data&&attempt.data.ok===false){const msg=attempt.data&&attempt.data.error||`${tr("Request failed")} (${attempt.res.status})`;throw new Error(msg)}return attempt.data}async function ownerClientsRequest(method="GET",body=void 0){const headers={...sessionHeaders()};if(body!==void 0)headers["Content-Type"]="application/json";const res=await fetch("/app/api/owner_clients",{method:String(method||"GET").toUpperCase(),credentials:"same-origin",headers,body:body!==void 0?JSON.stringify(body):void 0});const ct=res.headers.get("Content-Type")||"";let data=null;if(ct.includes("application/json")){try{data=await res.json()}catch(_){}}if(!res.ok||data&&data.ok===false){const msg=data&&data.error||`${tr("Request failed")} (${res.status})`;throw new Error(msg)}return data}async function refreshWorkspaces(force=true){if(!isOwnerAllowed()||st.clientsLoading&&!force)return;st.clientsLoading=true;st.clientsError="";rerenderMain();try{const res=await ownerClientsRequest("GET");st.clientsList=Array.isArray(res&&res.tenants)?res.tenants:[];st.clientsLoadedOnce=true}catch(err){st.clientsError=err?.message||tr("Failed to load client workspaces.")}finally{st.clientsLoading=false;rerenderMain()}}async function launchClientWorkspace(tenantSlug,target="overview"){const slug=String(tenantSlug||"").trim().toLowerCase();if(!slug||st.clientsBusySlug)return;let popup=null;try{popup=window.open("about:blank","_blank");if(popup)popup.opener=null}catch(_){popup=null}st.clientsBusySlug=`${slug}:${target}`;st.clientsError="";rerenderMain();try{const res=await ownerClientsRequest("POST",{action:"launch_ticket",tenantSlug:slug,target:target==="seats"?"seats":"overview"});const url=res&&res.launchUrl;if(!url)throw new Error(tr("Failed to mint workspace launch ticket."));if(popup&&!popup.closed){popup.location.href=url}else{window.location.assign(url)}}catch(err){if(popup&&!popup.closed){try{popup.close()}catch(_){}}st.clientsError=err?.message||tr("Failed to open client workspace.")}finally{st.clientsBusySlug="";rerenderMain()}}function rerenderMain(){if(window.MFG_ENTERPRISE&&typeof window.MFG_ENTERPRISE.safeRender==="function"){window.MFG_ENTERPRISE.safeRender()}renderModalsDom()}function _auditStaticLabels(){return[tr("Owner Billing Studio"),tr("Manage client invoices, guided Whish slips, net settlement fees, and monthly retainers."),tr("Issue Invoice"),tr("New Retainer"),tr("Refresh"),tr("Pending Verification"),tr("Awaiting Payment"),tr("Settled (Gross / Net)"),tr("Active Retainers (MRR)"),tr("Payment Rails"),tr("Invoices"),tr("Recurring Retainers"),tr("Showcase Leads"),tr("All Invoices"),tr("Opened 48h+"),tr("Unpaid"),tr("Paid"),tr("Drafts"),tr("Void"),tr("Search client, company, or invoice no..."),tr("Invoice"),tr("Client & Workspace"),tr("Status & Telemetry"),tr("Rails"),tr("Gross"),tr("Fee"),tr("Net Settled"),tr("Views"),tr("Actions"),tr("Opened >= 48h"),tr("WhatsApp Follow-Up"),tr("Inspect"),tr("Copy Link"),tr("Link Copied"),tr("Send Draft"),tr("Fee Pending"),tr("Set Fee"),tr("Zero Fee"),tr("Payment Due"),tr("Opened"),tr("Sent"),tr("Draft"),tr("Voided"),tr("Overdue"),tr("No invoices match the current filter."),tr("Monthly Retainer Schedules"),tr("Issue Cycle Now"),tr("Pause"),tr("Resume"),tr("Cancel"),tr("Confirm Cancel"),tr("Active"),tr("Paused"),tr("Cancelled"),tr("Next Due"),tr("Billing Day"),tr("Auto-Issue Enabled"),tr("Manual Issue"),tr("No retainer schedules yet."),tr("Convert Showcase Leads"),tr("Convert to Invoice"),tr("Converted"),tr("No website inquiries recorded yet."),tr("Issue Client Invoice"),tr("Client Name"),tr("Company Name"),tr("Client Email"),tr("WhatsApp Phone"),tr("Tenant Slug"),tr("Pricing Mode"),tr("Pricing Scope"),tr("Custom Line Items"),tr("Industry Vertical"),tr("Entity Scale"),tr("Included Modules"),tr("Description"),tr("Qty"),tr("Unit USD"),tr("Add Line"),tr("Payment Rails Mode"),tr("Smart Auto"),tr("Manual Selection"),tr("Card Processing Fee"),tr("No Surcharge"),tr("Add 2.9% Card Fee"),tr("Display Currency"),tr("USD Only"),tr("FX Rate"),tr("Optional VAT"),tr("No Tax"),tr("Include 11% VAT"),tr("Language"),tr("Send Email Now"),tr("Invoice Notes"),tr("Save Draft"),tr("Issue & Copy Link"),tr("Invoice Inspector"),tr("Whish Proof Slip"),tr("Payment Attempts"),tr("Activity Timeline"),tr("Verification Note"),tr("Confirm Whish Payment"),tr("Rejection Reason"),tr("Reject Proof"),tr("Resend Official Receipt"),tr("Rotate Pay Link"),tr("Void Reason"),tr("Void Invoice"),tr("Tap Again to Void"),tr("Open Pay Link"),tr("Monthly Retainer Schedule"),tr("Plan Title"),tr("Seats"),tr("Monthly Amount (USD)"),tr("Next Due Date"),tr("Remind Days Before"),tr("Save Retainer"),tr("Record Settled Gateway Fee"),tr("Gross Settled"),tr("Gateway Fee (USD)"),tr("Fee Note"),tr("Save Fee"),tr("Close"),tr("Loading billing ledger..."),tr("Smart Auto (>= $2,000 setup routes to zero-fee Whish; retainers & < $2,000 include active cards)."),tr("Yes"),tr("No"),tr("Open PDF Proof"),tr("inc. 2.9% fee"),tr("Monthly Retainer"),tr("ISABI Systems Monthly Care & Hosting"),tr("ISABI Systems Enterprise Setup"),tr("Whish slips awaiting confirmation"),tr("active"),tr("Whish + hosted gateways"),tr("Whish Transfer"),tr("Whish Pay"),tr("Tap Card"),tr("Stripe Card"),tr("Core ERP Suite"),tr("Dashboards"),tr("CoA Statements"),tr("Intelligence Pack"),tr("Attendance Kiosk"),tr("POS Module"),tr("1 Company ($0)"),tr("2 to 4 Entities (+$500)"),tr("5+ Entities (+$1,400)"),tr("Confirmed on Whish balance"),tr("Slip amount does not match invoice"),tr("Optional void reason"),tr("Bank or gateway statement"),tr("Owner Authenticator Verification"),tr("Confirm this billing action with Owner Step-Up.")]}void _auditStaticLabels;async function refreshOverview(force=true){if(!isOwnerAllowed()||st.loading&&!force)return;st.loading=true;st.error="";rerenderMain();try{const res=await apiRequest("/overview");st.summary=res.summary||null;st.invoices=Array.isArray(res.invoices)?res.invoices:[];st.leads=Array.isArray(res.leads)?res.leads:[];st.retainers=Array.isArray(res.retainers)?res.retainers:[];st.gateways=Array.isArray(res.gateways)?res.gateways:[];st.tenants=Array.isArray(res.tenants)?res.tenants:[];st.loadedOnce=true;if(st.inspectId){const fresh=await apiRequest(`/invoices/${encodeURIComponent(st.inspectId)}`).catch(()=>null);if(fresh)st.inspectDetail=fresh}}catch(err){st.error=err?.message||tr("Failed to load Owner Billing Studio.")}finally{st.loading=false;rerenderMain()}}function defaultIssueForm(prefill={}){return{lead_id:prefill.lead_id||null,client_name:prefill.client_name||"",client_company:prefill.client_company||"",client_email:prefill.client_email||"",client_phone:prefill.client_phone||"",tenant_slug:prefill.tenant_slug||"",pricing_mode:prefill.items?"custom":"scope",scope_ind:prefill.scope_ind||"manufacturing",scope_scale:prefill.scope_scale||"2",scope_mods:prefill.scope_mods||["core","dashboards","statements","ask"],items:prefill.items||[{title:tr("ISABI Systems Enterprise Setup"),qty:"1",unitUsd:"1200.00"}],rails_mode:"auto",manual_rails:["whish_transfer"],include_card_fee:false,display_currency:"",display_fx_rate:"",tax_enabled:false,lang:prefill.lang||"en",send_email:Boolean(prefill.client_email),due_date:"",notes:prefill.notes||""}}function previewIssueCalc(f){let baseMinor=0;if(f.pricing_mode==="scope"){const mods=f.scope_mods.includes("core")?f.scope_mods:["core",...f.scope_mods];for(const mid of mods){const m=SCOPE_MODULES.find(x=>x.id===mid);if(m)baseMinor+=m.costUsd*100}const sc=SCOPE_SCALES.find(x=>x.id===f.scope_scale);if(sc)baseMinor+=sc.addUsd*100}else{for(const row of f.items||[]){const q=Math.max(1,parseInt(row.qty||"1",10)||1);const u=parseUsdToMinor(row.unitUsd);if(Number.isInteger(u)&&u>=0)baseMinor+=q*u}}const feeMinor=f.include_card_fee&&baseMinor>0?Math.round(baseMinor*290/1e4):0;const subtotalMinor=baseMinor+feeMinor;const taxMinor=f.tax_enabled?Math.round(subtotalMinor*1100/1e4):0;const totalMinor=subtotalMinor+taxMinor;const activeHosted=(st.gateways||[]).filter(g=>g.configured&&g.id!=="whish_transfer").map(g=>g.id);const smartRails=totalMinor<2e5?["whish_transfer",...activeHosted]:["whish_transfer"];return{baseMinor,feeMinor,subtotalMinor,taxMinor,totalMinor,smartRails}}function openIssueModal(prefill={}){st.issueForm=defaultIssueForm(prefill);st.issueErr="";st.issueBusy=false;st.issueOpen=true;renderModalsDom()}function openRetainerModal(prefill={}){st.retainerForm={tenant_slug:prefill.tenant_slug||(st.tenants[0]?.slug||""),client_name:prefill.client_name||"",client_company:prefill.client_company||"",client_email:prefill.client_email||"",client_phone:prefill.client_phone||"",title:prefill.title||tr("ISABI Systems Monthly Care & Hosting"),seats:String(prefill.seats||5),amountUsd:prefill.amountUsd||"850.00",billing_day:String(prefill.billing_day||5),next_due_date:prefill.next_due_date||new Date(Date.now()+5*864e5).toISOString().slice(0,10),remind_days_before:String(prefill.remind_days_before||5),auto_issue:true,auto_send_email:true,lang:"en"};st.retainerErr="";st.retainerBusy=false;st.retainerModalOpen=true;renderModalsDom()}function openFeeModal(payment){if(!payment)return;st.feePayment=payment;st.feeUsdInput=(Number(payment.gateway_fee_minor||0)/100).toFixed(2);st.feeNoteInput="";st.feeErr="";st.feeBusy=false;st.feeModalOpen=true;renderModalsDom()}let _inspectReqSeq=0;async function openInspectDrawer(invoiceId){const targetId=String(invoiceId||"");const seq=++_inspectReqSeq;st.inspectId=targetId;st.inspectDetail=null;st.inspectError="";st.inspectLoading=true;st.confirmNote="";st.rejectReason="";st.voidReason="";st.voidArmedAt=0;st.voidArmedInvId="";renderModalsDom();try{const detail=await apiRequest(`/invoices/${encodeURIComponent(targetId)}`);if(seq!==_inspectReqSeq||st.inspectId!==targetId)return;st.inspectDetail=detail}catch(err){if(seq!==_inspectReqSeq||st.inspectId!==targetId)return;st.inspectError=err?.message||tr("Failed to load invoice details.")}finally{if(seq===_inspectReqSeq&&st.inspectId===targetId){st.inspectLoading=false;renderModalsDom()}}}function closeAllModals(){st.issueOpen=false;st.inspectId="";st.inspectDetail=null;st.retainerModalOpen=false;st.feeModalOpen=false;st.voidArmedAt=0;st.voidArmedInvId="";renderModalsDom()}async function submitIssue(asDraft){if(st.issueBusy||!st.issueForm)return;const f=st.issueForm;if(!String(f.client_name||"").trim()&&!String(f.client_company||"").trim()){st.issueErr=tr("Client Name or Company Name is required.");renderModalsDom();return}const payload={lead_id:f.lead_id||void 0,client_name:f.client_name.trim(),client_company:f.client_company.trim(),client_email:f.client_email.trim(),client_phone:f.client_phone.trim(),tenant_slug:f.tenant_slug.trim().toLowerCase(),enabled_rails:f.rails_mode==="auto"?"auto":f.manual_rails.length?f.manual_rails:["whish_transfer"],include_card_fee_bps:f.include_card_fee?290:0,display_currency:f.display_currency||void 0,display_fx_rate:f.display_currency?f.display_fx_rate||DISPLAY_CURRENCY_RATES[f.display_currency]:void 0,tax_enabled:Boolean(f.tax_enabled),tax_rate_bps:f.tax_enabled?1100:0,tax_label:f.tax_enabled?"VAT (11%)":"",lang:f.lang||"en",send_email:Boolean(!asDraft&&f.send_email),status:asDraft?"draft":"sent",due_date:f.due_date||void 0,notes:f.notes.trim()||void 0};if(f.pricing_mode==="scope"){payload.scope={ind:f.scope_ind,scale:f.scope_scale,mods:f.scope_mods.includes("core")?f.scope_mods:["core",...f.scope_mods]}}else{const items=[];for(const row of f.items||[]){const title=String(row.title||"").trim();const qty=parseInt(row.qty||"1",10);const unitMinor=parseUsdToMinor(row.unitUsd);if(!title||!Number.isInteger(qty)||qty<1||!Number.isInteger(unitMinor)||unitMinor<=0){st.issueErr=tr("Every line item requires a title, valid quantity, and positive USD amount.");renderModalsDom();return}items.push({title,kind:"setup",qty,unit_amount_minor:unitMinor})}payload.items=items}st.issueBusy=true;st.issueErr="";renderModalsDom();try{const res=await apiRequest("/invoices",{method:"POST",body:payload});if(res&&res.payUrl&&navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(res.payUrl).catch(()=>{})}st.issueOpen=false;await refreshOverview(true)}catch(err){st.issueErr=err?.message||tr("Failed to issue invoice.");st.issueBusy=false;renderModalsDom()}}async function submitRetainer(){if(st.retainerBusy||!st.retainerForm)return;const f=st.retainerForm;const amtMinor=parseUsdToMinor(f.amountUsd);if(!String(f.client_name||"").trim()&&!String(f.client_company||"").trim()){st.retainerErr=tr("Client Name or Company Name is required.");renderModalsDom();return}if(!Number.isInteger(amtMinor)||amtMinor<=0){st.retainerErr=tr("Monthly Amount (USD) must be positive.");renderModalsDom();return}st.retainerBusy=true;st.retainerErr="";renderModalsDom();try{await apiRequest("/retainers",{method:"POST",body:{tenant_slug:f.tenant_slug.trim().toLowerCase(),client_name:f.client_name.trim(),client_company:f.client_company.trim(),client_email:f.client_email.trim(),client_phone:f.client_phone.trim(),title:f.title.trim()||tr("Monthly Retainer"),seats:Math.max(1,parseInt(f.seats||"1",10)||1),amount_minor:amtMinor,billing_day:Math.max(1,Math.min(28,parseInt(f.billing_day||"1",10)||1)),next_due_date:f.next_due_date.trim(),remind_days_before:Math.max(0,Math.min(30,parseInt(f.remind_days_before||"5",10)||5)),enabled_rails:"auto",auto_issue:Boolean(f.auto_issue),auto_send_email:Boolean(f.auto_send_email),lang:f.lang||"en"}});st.retainerModalOpen=false;await refreshOverview(true)}catch(err){st.retainerErr=err?.message||tr("Failed to create retainer schedule.");st.retainerBusy=false;renderModalsDom()}}async function submitFee(){if(st.feeBusy||!st.feePayment)return;const feeMinor=parseUsdToMinor(st.feeUsdInput);const gross=Number(st.feePayment.amount_minor||0);if(!Number.isInteger(feeMinor)||feeMinor<0||feeMinor>gross){st.feeErr=tr("Gateway fee must be between $0.00 and the settled gross amount.");renderModalsDom();return}st.feeBusy=true;st.feeErr="";renderModalsDom();try{await apiRequest(`/payments/${encodeURIComponent(st.feePayment.id)}/fee`,{method:"POST",body:{gateway_fee_minor:feeMinor,note:st.feeNoteInput.trim()}},tr("Confirm Fee Adjustment"));st.feeModalOpen=false;await refreshOverview(true)}catch(err){st.feeErr=err?.message||tr("Failed to record gateway fee.");st.feeBusy=false;renderModalsDom()}}function statusBadgeHtml(inv){const s=String(inv.status||"sent");const cls=s==="paid"?"paid":s==="pending_verification"?"pending":s==="viewed"?"viewed":s==="draft"?"draft":s==="void"?"void":"sent";const lbl=s==="paid"?tr("Paid"):s==="pending_verification"?tr("Pending Verification"):s==="viewed"?tr("Opened"):s==="draft"?tr("Draft"):s==="void"?tr("Voided"):tr("Sent");let out=`<span class="ob-badge ${cls}">${esc(lbl)}</span>`;if(inv.stale_viewed_48h){out+=` <span class="ob-badge stale" title="${esc(String(inv.stale_viewed_hours||48))}h">${esc(tr("Opened >= 48h"))}</span>`}else if(inv.is_overdue){out+=` <span class="ob-badge void">${esc(tr("Overdue"))}</span>`}return out}function filteredInvoices(){const q=String(st.searchQuery||"").trim().toLowerCase();return(st.invoices||[]).filter(inv=>{if(st.tenantFilter&&String(inv.tenant_slug||"").toLowerCase()!==st.tenantFilter)return false;if(st.filterStatus==="pending_verification"&&inv.status!=="pending_verification")return false;if(st.filterStatus==="stale_48h"&&!inv.stale_viewed_48h)return false;if(st.filterStatus==="unpaid"&&!["sent","viewed","pending_verification"].includes(inv.status))return false;if(st.filterStatus==="paid"&&inv.status!=="paid")return false;if(st.filterStatus==="draft"&&inv.status!=="draft")return false;if(st.filterStatus==="void"&&inv.status!=="void")return false;if(q){const hay=`${inv.invoice_number} ${inv.receipt_number||""} ${inv.client_company} ${inv.client_name} ${inv.tenant_slug}`.toLowerCase();if(!hay.includes(q))return false}return true})}function renderStudio(){if(!isOwnerAllowed()){return`<div class="panel-card"><p class="muted">${esc(tr("This workspace is restricted to Platform Owners."))}</p></div>`}if(!st.loadedOnce&&!st.loading&&!st.error){window.setTimeout(()=>refreshOverview(false),0)}const sum=st.summary||{funnel:{pending_verification:0,sent:0,viewed:0,stale_48h:0,paid:0},gross_paid_minor:0,gateway_fees_minor:0,net_settled_minor:0,open_receivable_minor:0,active_retainers:0,mrr_minor:0};const fn=sum.funnel||{};const activeGwCount=(st.gateways||[]).filter(g=>g.configured).length;const invRows=filteredInvoices();let bodyHtml="";if(st.loading&&!st.loadedOnce){bodyHtml=`<div class="ob-panel" style="padding:28px;text-align:center;"><span class="muted">${esc(tr("Loading billing ledger..."))}</span></div>`}else if(st.section==="retainers"){const cards=(st.retainers||[]).map(ret=>{const isCancArmed=st.retainerCancelArmedId===ret.id&&Date.now()-st.retainerCancelArmedAt>=450;const badgeCls=ret.status==="active"?"paid":ret.status==="paused"?"pending":"void";const statusTxt=ret.status==="active"?tr("Active"):ret.status==="paused"?tr("Paused"):tr("Cancelled");return`<div class="ob-subcard" data-ret-id="${esc(ret.id)}">
          <div class="ob-subcard-head">
            <div>
              <strong>${esc(ret.client_company||ret.client_name)}</strong>
              ${ret.tenant_slug?` <span class="ob-badge tenant">${esc(ret.tenant_slug)}</span>`:""}
              <div class="muted" style="font-size:12px;margin-top:2px;">${esc(ret.title)}</div>
            </div>
            <span class="ob-badge ${badgeCls}">${esc(statusTxt)}</span>
          </div>
          <div class="ob-summary-bar" style="padding:8px 10px;">
            <span data-mono-ok="1" style="font-weight:800;">${esc(fmtUsdMinor(ret.amount_minor))} / mo</span>
            <span style="font-size:12px;">${esc(tr("Billing Day"))}: ${esc(String(ret.billing_day))} · ${esc(tr("Next Due"))}: ${esc(ret.next_due_date)}</span>
          </div>
          <div style="font-size:12px;color:#5c5043;">${esc(ret.auto_issue?tr("Auto-Issue Enabled"):tr("Manual Issue"))} · ${esc(String(ret.seats))} ${esc(tr("Seats"))}</div>
          <div class="ob-row-actions">
            ${ret.status==="active"?`<button type="button" class="ob-btn sm emerald" data-ob-ret-issue="${esc(ret.id)}">${esc(tr("Issue Cycle Now"))}</button>`:""}
            ${ret.status==="active"?`<button type="button" class="ob-btn sm" data-ob-ret-pause="${esc(ret.id)}">${esc(tr("Pause"))}</button>`:""}
            ${ret.status==="paused"?`<button type="button" class="ob-btn sm" data-ob-ret-resume="${esc(ret.id)}">${esc(tr("Resume"))}</button>`:""}
            ${ret.status!=="cancelled"?`<button type="button" class="ob-btn sm danger${isCancArmed?" is-armed":""}" data-ob-ret-cancel="${esc(ret.id)}">${esc(isCancArmed?tr("Confirm Cancel"):tr("Cancel"))}</button>`:""}
          </div>
        </div>`}).join("");bodyHtml=`<div class="ob-panel">${cards?`<div class="ob-cards-list">${cards}</div>`:`<div style="padding:28px;text-align:center;" class="muted">${esc(tr("No retainer schedules yet."))}</div>`}</div>`}else if(st.section==="leads"){const lCards=(st.leads||[]).map(ld=>{const conv=ld.converted_invoice;const composed=leadComposedLink(ld.notes);return`<div class="ob-subcard" data-lead-id="${esc(String(ld.id))}">
          <div class="ob-subcard-head">
            <div>
              <strong>${esc(ld.company_name||ld.full_name)}</strong>
              <div class="muted" style="font-size:12px;">${esc(ld.full_name)} · ${esc(ld.industry||"ISABI")}</div>
            </div>
            ${conv?`<span class="ob-badge paid">${esc(tr("Converted"))}: ${esc(conv.invoice_number)}</span>`:`<span class="ob-badge viewed">${esc(String(ld.lang||"en").toUpperCase())}</span>`}
          </div>
          <div style="font-size:12px;color:#5c5043;">${esc(ld.contact||"")}</div>
          ${ld.notes?`<div style="font-size:12px;color:#6f6458;white-space:pre-line;overflow-wrap:anywhere;">${esc(ld.notes)}</div>`:""}
          <div class="ob-row-actions">
            <button type="button" class="ob-btn sm primary" data-ob-convert-lead="${esc(String(ld.id))}">${esc(tr("Convert to Invoice"))}</button>
            ${composed?`<a class="ob-btn sm" href="${esc(composed.open)}" target="_blank" rel="noopener noreferrer" data-ob-lead-composed="${esc(String(ld.id))}">${esc(tr("Open composed system"))}</a>
            <a class="ob-btn sm" href="${esc(composed.print)}" target="_blank" rel="noopener noreferrer" data-ob-lead-spec="${esc(String(ld.id))}">${esc(tr("Print spec sheet"))}</a>`:""}
          </div>
        </div>`}).join("");bodyHtml=`<div class="ob-panel">${lCards?`<div class="ob-cards-list">${lCards}</div>`:`<div style="padding:28px;text-align:center;" class="muted">${esc(tr("No website inquiries recorded yet."))}</div>`}</div>`}else{const trs=invRows.map(inv=>{const pay=inv.latest_payment||null;const grossMinor=inv.status==="paid"?inv.amount_paid_minor||inv.total_minor:inv.total_minor;const feeMinor=pay?Number(pay.gateway_fee_minor||0):0;const netMinor=pay?Number(pay.net_settled_minor||Math.max(0,grossMinor-feeMinor)):grossMinor;const feeCell=inv.status!=="paid"?'<span class="muted">-</span>':pay&&pay.fee_pending?`<button type="button" class="ob-btn sm" data-ob-open-fee="${esc(pay.id)}">${esc(tr("Set Fee"))}</button>`:pay&&pay.rail==="whish_transfer"?`<span class="muted" title="${esc(tr("Zero Fee"))}">$0.00</span>`:`<button type="button" class="ob-btn sm" data-ob-open-fee="${esc(pay?pay.id:"")}" data-mono-ok="1">${esc(fmtUsdMinor(feeMinor))}</button>`;const railTags=(inv.enabled_rails||[]).map(r=>`<span class="ob-rail-tag">${esc(RAIL_LABELS[r]?tr(RAIL_LABELS[r]):r)}</span>`).join("");return`<tr data-ob-inv-row="${esc(inv.id)}">
          <td>
            <div style="font-weight:800;" data-mono-ok="1">${esc(inv.invoice_number)}</div>
            ${inv.receipt_number?`<div class="muted" style="font-size:11px;" data-mono-ok="1">${esc(inv.receipt_number)}</div>`:""}
            <div class="muted" style="font-size:11px;">${esc(inv.issue_date||"")}</div>
          </td>
          <td>
            <div style="font-weight:700;">${esc(inv.client_company||inv.client_name)}</div>
            <div class="muted" style="font-size:12px;">${esc(inv.client_name)}${inv.tenant_slug?` · <span class="ob-badge tenant">${esc(inv.tenant_slug)}</span>`:""}</div>
          </td>
          <td>
            <div>${statusBadgeHtml(inv)}</div>
            ${inv.whatsapp_followup_url?`<div style="margin-top:6px;"><a class="ob-wa-link" href="${esc(inv.whatsapp_followup_url)}" target="_blank" rel="noopener noreferrer">${esc(tr("WhatsApp Follow-Up"))}</a></div>`:""}
          </td>
          <td><div class="ob-rail-tags">${railTags}</div></td>
          <td class="num" data-mono-ok="1" style="font-weight:700;">${esc(fmtUsdMinor(grossMinor))}</td>
          <td class="num">${feeCell}</td>
          <td class="num" data-mono-ok="1" style="font-weight:800;">${inv.status==="paid"?esc(fmtUsdMinor(netMinor)):'<span class="muted">-</span>'}</td>
          <td class="num" data-mono-ok="1">${esc(String(inv.view_count||0))}</td>
          <td>
            <div class="ob-row-actions">
              <button type="button" class="ob-btn sm" data-ob-inspect="${esc(inv.id)}">${esc(tr("Inspect"))}</button>
              <button type="button" class="ob-btn sm" data-ob-copy="${esc(inv.payUrl||"")}">${esc(tr("Copy Link"))}</button>
              ${inv.tenant_slug?`<button type="button" class="ob-btn sm" data-ob-launch-client="${esc(inv.tenant_slug)}" data-ob-launch-target="overview">${esc(tr("Open Workspace"))}</button>`:""}
              ${inv.status==="draft"?`<button type="button" class="ob-btn sm emerald" data-ob-send-draft="${esc(inv.id)}">${esc(tr("Send Draft"))}</button>`:""}
            </div>
          </td>
        </tr>`}).join("");bodyHtml=`<div class="ob-panel">
        <div class="ob-table-wrap">
          <table class="ob-table">
            <thead>
              <tr>
                <th>${esc(tr("Invoice"))}</th>
                <th>${esc(tr("Client & Workspace"))}</th>
                <th>${esc(tr("Status & Telemetry"))}</th>
                <th>${esc(tr("Rails"))}</th>
                <th class="num">${esc(tr("Gross"))}</th>
                <th class="num">${esc(tr("Fee"))}</th>
                <th class="num">${esc(tr("Net Settled"))}</th>
                <th class="num">${esc(tr("Views"))}</th>
                <th>${esc(tr("Actions"))}</th>
              </tr>
            </thead>
            <tbody>${trs||`<tr><td colspan="9" style="text-align:center;padding:28px;" class="muted">${esc(tr("No invoices match the current filter."))}</td></tr>`}</tbody>
          </table>
        </div>
      </div>`}const filterBtns=[["all",tr("All Invoices")],["pending_verification",`${tr("Pending Verification")} (${fn.pending_verification||0})`],["stale_48h",`${tr("Opened 48h+")} (${fn.stale_48h||0})`],["unpaid",tr("Unpaid")],["paid",tr("Paid")],["draft",tr("Drafts")],["void",tr("Void")]].map(([id,label])=>`<button type="button" class="ob-chip${st.filterStatus===id?" active":""}" data-ob-filter="${esc(id)}">${esc(label)}</button>`).join("");const tenantChips=(st.tenants||[]).slice(0,6).map(t=>`<button type="button" class="ob-chip${st.tenantFilter===t.slug?" active":""}" data-ob-tenant="${esc(t.slug)}">${esc(t.slug)} (${t.count})</button>`).join("");return`<div class="ob-studio" id="ownerBillingStudio">
      <div class="ob-hero">
        <div>
          <h2 class="ob-hero-title">${esc(tr("Owner Billing Studio"))}</h2>
          <p class="ob-hero-sub">${esc(tr("Manage client invoices, guided Whish slips, net settlement fees, and monthly retainers."))}</p>
        </div>
        <div class="ob-hero-actions">
          <button type="button" class="ob-btn primary" id="obIssueBtn">+ ${esc(tr("Issue Invoice"))}</button>
          <button type="button" class="ob-btn" id="obRetainerBtn">+ ${esc(tr("New Retainer"))}</button>
          <button type="button" class="ob-btn" id="obOpenClientsBtn">${esc(tr("Client Workspaces"))}</button>
          <button type="button" class="ob-btn" id="obRefreshBtn">${esc(tr("Refresh"))}</button>
        </div>
      </div>

      ${st.error?`<div class="ob-err">${esc(st.error)}</div>`:""}

      <div class="ob-kpi-grid">
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Pending Verification"))}</div>
          <div class="ob-kpi-val amber" data-mono-ok="1">${esc(String(fn.pending_verification||0))}</div>
          <div class="ob-kpi-sub">${esc(tr("Whish slips awaiting confirmation"))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Awaiting Payment"))}</div>
          <div class="ob-kpi-val brass" data-mono-ok="1">${esc(fmtUsdMinor(sum.open_receivable_minor||0))}</div>
          <div class="ob-kpi-sub">${esc(tr("Opened 48h+"))}: ${esc(String(fn.stale_48h||0))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Settled (Gross / Net)"))}</div>
          <div class="ob-kpi-val emerald" data-mono-ok="1">${esc(fmtUsdMinor(sum.net_settled_minor||0))}</div>
          <div class="ob-kpi-sub" data-mono-ok="1">${esc(tr("Gross"))}: ${esc(fmtUsdMinor(sum.gross_paid_minor||0))} · ${esc(tr("Fee"))}: ${esc(fmtUsdMinor(sum.gateway_fees_minor||0))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Active Retainers (MRR)"))}</div>
          <div class="ob-kpi-val brass" data-mono-ok="1">${esc(fmtUsdMinor(sum.mrr_minor||0))}</div>
          <div class="ob-kpi-sub">${esc(String(sum.active_retainers||0))} ${esc(tr("active"))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Payment Rails"))}</div>
          <div class="ob-kpi-val" data-mono-ok="1">${esc(String(activeGwCount||1))}/4</div>
          <div class="ob-kpi-sub">${esc(tr("Whish + hosted gateways"))}</div>
        </div>
      </div>

      <div class="ob-toolbar">
        <div class="ob-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${st.section==="invoices"}" class="ob-tab-btn${st.section==="invoices"?" active":""}" data-ob-sec="invoices">${esc(tr("Invoices"))} (${st.invoices.length})</button>
          <button type="button" role="tab" aria-selected="${st.section==="retainers"}" class="ob-tab-btn${st.section==="retainers"?" active":""}" data-ob-sec="retainers">${esc(tr("Recurring Retainers"))} (${st.retainers.length})</button>
          <button type="button" role="tab" aria-selected="${st.section==="leads"}" class="ob-tab-btn${st.section==="leads"?" active":""}" data-ob-sec="leads">${esc(tr("Showcase Leads"))} (${st.leads.length})</button>
        </div>
        ${st.section==="invoices"?`<input type="text" class="ob-search" id="obSearchInput" value="${esc(st.searchQuery)}" placeholder="${esc(tr("Search client, company, or invoice no..."))}">`:""}
      </div>

      ${st.section==="invoices"?`<div class="ob-filters">${filterBtns}${tenantChips}</div>`:""}

      ${bodyHtml}
    </div>`}function renderWorkspacesStudio(){if(!isOwnerAllowed()){return`<div class="panel-card"><p class="muted">${esc(tr("This workspace is restricted to Platform Owners."))}</p></div>`}if(!st.clientsLoadedOnce&&!st.clientsLoading&&!st.clientsError){window.setTimeout(()=>refreshWorkspaces(false),0)}const allTenants=Array.isArray(st.clientsList)?st.clientsList:[];const q=String(st.clientsSearch||"").trim().toLowerCase();const visible=allTenants.filter(t=>{if(!q)return true;const hay=`${t.clientName||""} ${t.tenantSlug||""} ${t.vertical||""} ${t.subdomainUrl||""}`.toLowerCase();return hay.includes(q)});const totalSeats=allTenants.reduce((acc,t)=>acc+Number(t.activeSeats||0),0);const totalOverlays=allTenants.filter(t=>t.hasOverlayWorkbook).length;const totalInvoices=allTenants.reduce((acc,t)=>acc+Number(t.invoiceCount||0),0);let cardsHtml="";if(st.clientsLoading&&!st.clientsLoadedOnce){cardsHtml=`<div class="ob-panel" style="padding:28px;text-align:center;"><span class="muted">${esc(tr("Loading client workspaces..."))}</span></div>`}else if(!visible.length){cardsHtml=`<div class="ob-panel muted" style="padding:28px;text-align:center;">${esc(allTenants.length?tr("No client workspaces match the search filter."):tr("No client workspaces provisioned yet."))}</div>`}else{const cards=visible.map(t=>{const slug=String(t.tenantSlug||"");const busyOpen=st.clientsBusySlug===`${slug}:overview`;const busySeats=st.clientsBusySlug===`${slug}:seats`;const sourceTxt=t.hasOverlayWorkbook?`${tr("Overlay Workbook")}${t.workbookAsOf?` · ${t.workbookAsOf}`:""}`:tr("Baseline Seed");const seatLabel=`${Number(t.activeSeats||0)} / ${Number(t.totalSeats||0)}`;const noAdminBadge=Number(t.adminSeats||0)===0?`<span class="ob-badge pending">${esc(tr("0 Admin seats"))}</span>`:"";return`<div class="ob-subcard ob-ws-card" data-ob-client-card="${esc(slug)}">
          <div class="ob-subcard-head">
            <div>
              <strong>${esc(t.clientName||slug)}</strong>
              <span class="ob-badge tenant">${esc(slug)}</span>
              ${t.vertical?`<span class="ob-badge viewed">${esc(tr(t.vertical))}</span>`:""}
            </div>
            ${noAdminBadge||`<span class="ob-badge paid">${esc(String(t.adminSeats))} ${esc(tr("Admin"))}</span>`}
          </div>
          <div class="ob-summary-bar ob-ws-meta-bar">
            <span>${esc(tr("Active Seats"))}: <strong data-mono-ok="1">${esc(seatLabel)}</strong></span>
            <span>${esc(tr("Data Source"))}: <strong>${esc(sourceTxt)}</strong></span>
            <span>${esc(tr("Invoices"))}: <strong data-mono-ok="1">${esc(String(t.invoiceCount||0))}</strong></span>
          </div>
          ${(()=>{const doorUrl=t.subdomainUrl||(t.pathUrl?`${window.location.origin}${t.pathUrl}`:"");return`<div class="ob-ws-url-row">
              <span class="ob-ws-url" data-mono-ok="1">${esc(doorUrl)}</span>
              <button type="button" class="ob-btn sm" data-ob-copy="${esc(doorUrl)}">${esc(tr("Copy Link"))}</button>
            </div>`})()}
          <div class="ob-row-actions">
            <button type="button" class="ob-btn sm primary" data-ob-launch-client="${esc(slug)}" data-ob-launch-target="overview"${busyOpen?" disabled":""}>${esc(busyOpen?tr("Opening..."):tr("Open Workspace"))}</button>
            <button type="button" class="ob-btn sm emerald" data-ob-launch-client="${esc(slug)}" data-ob-launch-target="seats"${busySeats?" disabled":""}>${esc(busySeats?tr("Opening..."):Number(t.adminSeats||0)===0?tr("Provision First Seat"):tr("Manage Seats"))}</button>
            <button type="button" class="ob-btn sm" data-ob-client-billing="${esc(slug)}">${esc(tr("Billing"))}</button>
          </div>
        </div>`}).join("");cardsHtml=`<div class="ob-panel"><div class="ob-cards-list ob-ws-grid">${cards}</div></div>`}return`<div class="ob-studio" id="ownerClientsStudio">
      <div class="ob-hero">
        <div>
          <h2 class="ob-hero-title">${esc(tr("Client Workspaces"))}</h2>
          <p class="ob-hero-sub">${esc(tr("Open client executive portals or manage seats directly from Platform Owner oversight."))}</p>
        </div>
        <div class="ob-hero-actions">
          <button type="button" class="ob-btn" id="obOpenBillingBtn">${esc(tr("Client Billing"))}</button>
          <button type="button" class="ob-btn primary" id="obClientsRefreshBtn">${esc(tr("Refresh"))}</button>
        </div>
      </div>

      ${st.clientsError?`<div class="ob-err">${esc(st.clientsError)}</div>`:""}

      <div class="ob-kpi-grid ob-kpi-grid-4">
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Active Workspaces"))}</div>
          <div class="ob-kpi-val brass" data-mono-ok="1">${esc(String(allTenants.length))}</div>
          <div class="ob-kpi-sub">${esc(tr("Isolated client tenants"))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Provisioned Client Seats"))}</div>
          <div class="ob-kpi-val emerald" data-mono-ok="1">${esc(String(totalSeats))}</div>
          <div class="ob-kpi-sub">${esc(tr("Active portal accounts"))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Overlay Workbooks"))}</div>
          <div class="ob-kpi-val" data-mono-ok="1">${esc(String(totalOverlays))}</div>
          <div class="ob-kpi-sub">${esc(tr("Live workbook uploads"))}</div>
        </div>
        <div class="ob-kpi">
          <div class="ob-kpi-lbl">${esc(tr("Issued Invoices"))}</div>
          <div class="ob-kpi-val amber" data-mono-ok="1">${esc(String(totalInvoices))}</div>
          <div class="ob-kpi-sub">${esc(tr("Linked billing statements"))}</div>
        </div>
      </div>

      <div class="ob-toolbar">
        <input type="text" class="ob-search" id="obClientsSearchInput" value="${esc(st.clientsSearch)}" placeholder="${esc(tr("Search business name, slug, or vertical..."))}">
      </div>

      ${cardsHtml}
    </div>`}function ensureModalHost(){let host=document.getElementById("obModalPortalHost");if(!host){host=document.createElement("div");host.id="obModalPortalHost";document.body.appendChild(host)}return host}function renderIssueModalHtml(){if(!st.issueOpen||!st.issueForm)return"";const f=st.issueForm;const calc=previewIssueCalc(f);const tenantQuick=(st.tenants||[]).map(t=>`<button type="button" class="ob-chip${f.tenant_slug===t.slug?" active":""}" data-ob-if-tenant="${esc(t.slug)}">${esc(t.slug)}</button>`).join("");const modChips=SCOPE_MODULES.map(m=>`<button type="button" class="ob-chip${f.scope_mods.includes(m.id)?" active":""}" data-ob-if-mod="${esc(m.id)}">${esc(tr(m.title))}</button>`).join("");const scaleChips=SCOPE_SCALES.map(sc=>`<button type="button" class="ob-chip${f.scope_scale===sc.id?" active":""}" data-ob-if-scale="${esc(sc.id)}">${esc(tr(sc.label))}</button>`).join("");const customLines=(f.items||[]).map((row,idx)=>`<div class="ob-line-row">
        <input type="text" class="ob-input" data-ob-line-title="${idx}" value="${esc(row.title)}" placeholder="${esc(tr("Description"))}">
        <input type="text" inputmode="numeric" class="ob-input" data-ob-line-qty="${idx}" value="${esc(row.qty)}" placeholder="${esc(tr("Qty"))}">
        <input type="text" inputmode="decimal" class="ob-input" data-ob-line-usd="${idx}" value="${esc(row.unitUsd)}" placeholder="${esc(tr("Unit USD"))}">
        <button type="button" class="ob-btn danger" data-ob-line-del="${idx}" aria-label="${esc(tr("Close"))}">x</button>
      </div>`).join("");return`<div class="ob-backdrop" id="obIssueModal">
      <div class="ob-dialog" role="dialog" aria-modal="true" aria-labelledby="obIssueTitle">
        <div class="modal-head">
          <h3 id="obIssueTitle">${esc(tr("Issue Client Invoice"))}</h3>
          <button type="button" class="modal-close" data-ob-close="1" aria-label="${esc(tr("Close"))}">&times;</button>
        </div>
        <div class="ob-dialog-body">
          ${st.issueErr?`<div class="ob-err">${esc(st.issueErr)}</div>`:""}
          <div class="ob-form-grid">
            <div class="ob-field">
              <label class="ob-field-label" for="obIfName">${esc(tr("Client Name"))}</label>
              <input id="obIfName" type="text" class="ob-input" data-ob-if-field="client_name" value="${esc(f.client_name)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obIfCompany">${esc(tr("Company Name"))}</label>
              <input id="obIfCompany" type="text" class="ob-input" data-ob-if-field="client_company" value="${esc(f.client_company)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obIfEmail">${esc(tr("Client Email"))}</label>
              <input id="obIfEmail" type="email" class="ob-input" data-ob-if-field="client_email" value="${esc(f.client_email)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obIfPhone">${esc(tr("WhatsApp Phone"))}</label>
              <input id="obIfPhone" type="tel" class="ob-input" data-ob-if-field="client_phone" value="${esc(f.client_phone)}" placeholder="+961 70 ...">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obIfTenant">${esc(tr("Tenant Slug"))}</label>
              <input id="obIfTenant" type="text" class="ob-input" data-ob-if-field="tenant_slug" value="${esc(f.tenant_slug)}" placeholder="client-slug">
            </div>
            <div class="ob-field">
              <span class="ob-field-label">${esc(tr("Language"))}</span>
              <div class="ob-chip-group">
                ${["en","ar","fr"].map(l=>`<button type="button" class="ob-chip${f.lang===l?" active":""}" data-ob-if-lang="${l}">${l.toUpperCase()}</button>`).join("")}
              </div>
            </div>
            ${tenantQuick?`<div class="ob-field full"><div class="ob-chip-group">${tenantQuick}</div></div>`:""}
            <div class="ob-field full">
              <span class="ob-field-label">${esc(tr("Pricing Mode"))}</span>
              <div class="ob-chip-group">
                <button type="button" class="ob-chip${f.pricing_mode==="scope"?" active":""}" data-ob-if-pmode="scope">${esc(tr("Pricing Scope"))}</button>
                <button type="button" class="ob-chip${f.pricing_mode==="custom"?" active":""}" data-ob-if-pmode="custom">${esc(tr("Custom Line Items"))}</button>
              </div>
            </div>
            ${f.pricing_mode==="scope"?`
              <div class="ob-field full">
                <span class="ob-field-label">${esc(tr("Entity Scale"))}</span>
                <div class="ob-chip-group">${scaleChips}</div>
              </div>
              <div class="ob-field full">
                <span class="ob-field-label">${esc(tr("Included Modules"))}</span>
                <div class="ob-chip-group">${modChips}</div>
              </div>
            `:`
              <div class="ob-field full">
                <span class="ob-field-label">${esc(tr("Custom Line Items"))}</span>
                <div style="display:flex;flex-direction:column;gap:8px;">${customLines}</div>
                <div style="margin-top:6px;"><button type="button" class="ob-btn sm" id="obAddLineBtn">+ ${esc(tr("Add Line"))}</button></div>
              </div>
            `}
            <div class="ob-field full">
              <span class="ob-field-label">${esc(tr("Payment Rails Mode"))}</span>
              <div class="ob-chip-group">
                <button type="button" class="ob-chip${f.rails_mode==="auto"?" active":""}" data-ob-if-rmode="auto">${esc(tr("Smart Auto"))}</button>
                <button type="button" class="ob-chip${f.rails_mode==="manual"?" active":""}" data-ob-if-rmode="manual">${esc(tr("Manual Selection"))}</button>
              </div>
              <div class="muted" style="font-size:11.5px;margin-top:3px;">${esc(tr("Smart Auto (>= $2,000 setup routes to zero-fee Whish; retainers & < $2,000 include active cards)."))}</div>
            </div>
            ${f.rails_mode==="manual"?`
              <div class="ob-field full">
                <div class="ob-chip-group">
                  ${Object.keys(RAIL_LABELS).map(rk=>`<button type="button" class="ob-chip${f.manual_rails.includes(rk)?" active":""}" data-ob-if-mrail="${rk}">${esc(tr(RAIL_LABELS[rk]))}</button>`).join("")}
                </div>
              </div>
            `:""}
            <div class="ob-field">
              <span class="ob-field-label">${esc(tr("Card Processing Fee"))}</span>
              <div class="ob-chip-group">
                <button type="button" class="ob-chip${!f.include_card_fee?" active":""}" data-ob-if-cfee="0">${esc(tr("No Surcharge"))}</button>
                <button type="button" class="ob-chip${f.include_card_fee?" active":""}" data-ob-if-cfee="1">${esc(tr("Add 2.9% Card Fee"))}</button>
              </div>
            </div>
            <div class="ob-field">
              <span class="ob-field-label">${esc(tr("Optional VAT"))}</span>
              <div class="ob-chip-group">
                <button type="button" class="ob-chip${!f.tax_enabled?" active":""}" data-ob-if-tax="0">${esc(tr("No Tax"))}</button>
                <button type="button" class="ob-chip${f.tax_enabled?" active":""}" data-ob-if-tax="1">${esc(tr("Include 11% VAT"))}</button>
              </div>
            </div>
            <div class="ob-field">
              <span class="ob-field-label">${esc(tr("Display Currency"))}</span>
              <div class="ob-chip-group">
                <button type="button" class="ob-chip${!f.display_currency?" active":""}" data-ob-if-ccy="">${esc(tr("USD Only"))}</button>
                <button type="button" class="ob-chip${f.display_currency==="LBP"?" active":""}" data-ob-if-ccy="LBP">LBP</button>
                <button type="button" class="ob-chip${f.display_currency==="KWD"?" active":""}" data-ob-if-ccy="KWD">KWD</button>
                <button type="button" class="ob-chip${f.display_currency==="SAR"?" active":""}" data-ob-if-ccy="SAR">SAR</button>
              </div>
            </div>
            ${f.display_currency?`
              <div class="ob-field">
                <label class="ob-field-label" for="obIfFx">${esc(tr("FX Rate"))}</label>
                <input id="obIfFx" type="text" inputmode="decimal" class="ob-input" data-ob-if-field="display_fx_rate" value="${esc(f.display_fx_rate||DISPLAY_CURRENCY_RATES[f.display_currency]||"")}">
              </div>
            `:""}
            <div class="ob-field">
              <span class="ob-field-label">${esc(tr("Send Email Now"))}</span>
              <div class="ob-chip-group">
                <button type="button" class="ob-chip${f.send_email?" active":""}" data-ob-if-email="1">${esc(tr("Yes"))}</button>
                <button type="button" class="ob-chip${!f.send_email?" active":""}" data-ob-if-email="0">${esc(tr("No"))}</button>
              </div>
            </div>
            <div class="ob-field full">
              <label class="ob-field-label" for="obIfNotes">${esc(tr("Invoice Notes"))}</label>
              <textarea id="obIfNotes" class="ob-textarea" data-ob-if-field="notes">${esc(f.notes)}</textarea>
            </div>
          </div>
          <div class="ob-summary-bar">
            <div>
              <strong data-mono-ok="1">${esc(fmtUsdMinor(calc.totalMinor))}</strong>
              ${calc.feeMinor>0?`<span class="muted" style="font-size:12px;margin-inline-start:8px;">(${esc(tr("inc. 2.9% fee"))} ${esc(fmtUsdMinor(calc.feeMinor))})</span>`:""}
            </div>
            <div class="muted" style="font-size:12px;">${esc(f.rails_mode==="auto"?calc.smartRails.map(r=>RAIL_LABELS[r]?tr(RAIL_LABELS[r]):r).join(" + "):f.manual_rails.map(r=>RAIL_LABELS[r]?tr(RAIL_LABELS[r]):r).join(" + "))}</div>
          </div>
        </div>
        <div class="ob-dialog-foot">
          <button type="button" class="ob-btn" data-ob-close="1">${esc(tr("Close"))}</button>
          <button type="button" class="ob-btn" id="obSaveDraftBtn" ${st.issueBusy?"disabled":""}>${esc(tr("Save Draft"))}</button>
          <button type="button" class="ob-btn primary" id="obSubmitIssueBtn" ${st.issueBusy?"disabled":""}>${esc(tr("Issue & Copy Link"))}</button>
        </div>
      </div>
    </div>`}function renderInspectDrawerHtml(){if(!st.inspectId)return"";const d=st.inspectDetail;const inv=d&&d.invoice?d.invoice:(st.invoices||[]).find(x=>x.id===st.inspectId);const pays=d&&d.payments||[];const evts=d&&d.events||[];const proofPay=pays.find(p=>p.has_proof||p.proof_r2_key)||null;const pendPay=pays.find(p=>p.status==="pending_verification")||null;const succPay=pays.find(p=>p.status==="succeeded")||null;const isVoidArmed=st.voidArmedInvId===st.inspectId&&Date.now()-st.voidArmedAt>=450;return`<div class="ob-backdrop is-drawer" id="obInspectDrawer">
      <div class="ob-dialog" role="dialog" aria-modal="true" aria-labelledby="obInspectTitle">
        <div class="modal-head">
          <h3 id="obInspectTitle">${esc(tr("Invoice Inspector"))}${inv?` · ${esc(inv.invoice_number)}`:""}</h3>
          <button type="button" class="modal-close" data-ob-close="1" aria-label="${esc(tr("Close"))}">&times;</button>
        </div>
        <div class="ob-dialog-body">
          ${st.inspectError?`<div class="ob-err">${esc(st.inspectError)}</div>`:""}
          ${st.inspectLoading&&!d?`<div class="muted">${esc(tr("Loading billing ledger..."))}</div>`:""}
          ${inv?`
            <div class="ob-summary-bar">
              <div>
                <div style="font-weight:800;">${esc(inv.client_company||inv.client_name)}</div>
                <div class="muted" style="font-size:12px;">${esc(inv.client_email||"")} ${inv.client_phone?`· ${esc(inv.client_phone)}`:""}</div>
              </div>
              <div>${statusBadgeHtml(inv)}</div>
            </div>
            <div class="ob-summary-bar">
              <span>${esc(tr("Gross"))}: <strong data-mono-ok="1">${esc(fmtUsdMinor(inv.total_minor))}</strong></span>
              <span>${esc(tr("Fee"))}: <strong data-mono-ok="1">${succPay?esc(fmtUsdMinor(succPay.gateway_fee_minor||0)):"$0.00"}</strong></span>
              <span>${esc(tr("Net Settled"))}: <strong data-mono-ok="1">${succPay?esc(fmtUsdMinor(succPay.net_settled_minor||inv.total_minor)):"-"}</strong></span>
            </div>
            <div class="ob-row-actions">
              ${inv.payUrl?`<a class="ob-btn sm" href="${esc(inv.payUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr("Open Pay Link"))}</a>`:""}
              ${inv.status==="paid"?`<button type="button" class="ob-btn sm" id="obResendReceiptBtn">${esc(tr("Resend Official Receipt"))}</button>`:""}
              ${inv.status!=="void"?`<button type="button" class="ob-btn sm" id="obRotateTokenBtn">${esc(tr("Rotate Pay Link"))}</button>`:""}
              ${succPay?`<button type="button" class="ob-btn sm" data-ob-open-fee="${esc(succPay.id)}">${esc(tr("Set Fee"))}</button>`:""}
            </div>
            ${proofPay?`
              <div class="ob-proof-box">
                <strong style="font-size:13px;">${esc(tr("Whish Proof Slip"))}</strong>
                ${String(proofPay.proof_mime||"").includes("pdf")?`<a class="ob-btn sm" href="/app/api/owner_billing/proofs/${esc(proofPay.id)}" target="_blank" rel="noopener noreferrer">${esc(tr("Open PDF Proof"))}</a>`:`<img class="ob-proof-img" src="/app/api/owner_billing/proofs/${esc(proofPay.id)}" alt="${esc(tr("Whish Proof Slip"))}">`}
                <div class="muted" style="font-size:12px;" data-mono-ok="1">Ref: ${esc(proofPay.reference_code||"-")} · ${esc(proofPay.sender_phone||"-")}</div>
              </div>
            `:""}
            ${inv.status!=="paid"&&inv.status!=="void"?`
              <div class="ob-form-grid">
                <div class="ob-field full">
                  <label class="ob-field-label" for="obConfirmNote">${esc(tr("Verification Note"))}</label>
                  <input id="obConfirmNote" type="text" class="ob-input" value="${esc(st.confirmNote)}" placeholder="${esc(tr("Confirmed on Whish balance"))}">
                </div>
              </div>
              <div class="ob-row-actions">
                <button type="button" class="ob-btn emerald" id="obConfirmPayBtn">${esc(tr("Confirm Whish Payment"))}</button>
              </div>
            `:""}
            ${pendPay?`
              <div class="ob-form-grid">
                <div class="ob-field full">
                  <label class="ob-field-label" for="obRejectReason">${esc(tr("Rejection Reason"))}</label>
                  <input id="obRejectReason" type="text" class="ob-input" value="${esc(st.rejectReason)}" placeholder="${esc(tr("Slip amount does not match invoice"))}">
                </div>
              </div>
              <div class="ob-row-actions">
                <button type="button" class="ob-btn danger" id="obRejectPayBtn">${esc(tr("Reject Proof"))}</button>
              </div>
            `:""}
            ${inv.status!=="paid"&&inv.status!=="void"?`
              <div class="ob-form-grid">
                <div class="ob-field full">
                  <label class="ob-field-label" for="obVoidReason">${esc(tr("Void Reason"))}</label>
                  <input id="obVoidReason" type="text" class="ob-input" value="${esc(st.voidReason)}" placeholder="${esc(tr("Optional void reason"))}">
                </div>
              </div>
              <div class="ob-row-actions">
                <button type="button" class="ob-btn danger${isVoidArmed?" is-armed":""}" id="obVoidBtn">${esc(isVoidArmed?tr("Tap Again to Void"):tr("Void Invoice"))}</button>
              </div>
            `:""}
            ${evts.length?`
              <div>
                <div class="ob-field-label" style="margin-bottom:6px;">${esc(tr("Activity Timeline"))}</div>
                <div class="ob-timeline">
                  ${evts.slice(0,12).map(ev=>`<div class="ob-tl-item"><span><strong>${esc(ev.event_type)}</strong> · ${esc(ev.actor||"")} ${ev.rail?`(${esc(ev.rail)})`:""}</span><span class="muted" data-mono-ok="1">${esc(String(ev.created_at||"").slice(0,16).replace("T"," "))}</span></div>`).join("")}
                </div>
              </div>
            `:""}
          `:""}
        </div>
        <div class="ob-dialog-foot">
          <button type="button" class="ob-btn" data-ob-close="1">${esc(tr("Close"))}</button>
        </div>
      </div>
    </div>`}function renderRetainerModalHtml(){if(!st.retainerModalOpen||!st.retainerForm)return"";const f=st.retainerForm;return`<div class="ob-backdrop" id="obRetainerModal">
      <div class="ob-dialog is-sm" role="dialog" aria-modal="true" aria-labelledby="obRetainerTitle">
        <div class="modal-head">
          <h3 id="obRetainerTitle">${esc(tr("Monthly Retainer Schedule"))}</h3>
          <button type="button" class="modal-close" data-ob-close="1" aria-label="${esc(tr("Close"))}">&times;</button>
        </div>
        <div class="ob-dialog-body">
          ${st.retainerErr?`<div class="ob-err">${esc(st.retainerErr)}</div>`:""}
          <div class="ob-form-grid">
            <div class="ob-field">
              <label class="ob-field-label" for="obRtName">${esc(tr("Client Name"))}</label>
              <input id="obRtName" type="text" class="ob-input" data-ob-rf-field="client_name" value="${esc(f.client_name)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtCompany">${esc(tr("Company Name"))}</label>
              <input id="obRtCompany" type="text" class="ob-input" data-ob-rf-field="client_company" value="${esc(f.client_company)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtEmail">${esc(tr("Client Email"))}</label>
              <input id="obRtEmail" type="email" class="ob-input" data-ob-rf-field="client_email" value="${esc(f.client_email)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtTenant">${esc(tr("Tenant Slug"))}</label>
              <input id="obRtTenant" type="text" class="ob-input" data-ob-rf-field="tenant_slug" value="${esc(f.tenant_slug)}">
            </div>
            <div class="ob-field full">
              <label class="ob-field-label" for="obRtTitle">${esc(tr("Plan Title"))}</label>
              <input id="obRtTitle" type="text" class="ob-input" data-ob-rf-field="title" value="${esc(f.title)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtUsd">${esc(tr("Monthly Amount (USD)"))}</label>
              <input id="obRtUsd" type="text" inputmode="decimal" class="ob-input" data-ob-rf-field="amountUsd" value="${esc(f.amountUsd)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtSeats">${esc(tr("Seats"))}</label>
              <input id="obRtSeats" type="text" inputmode="numeric" class="ob-input" data-ob-rf-field="seats" value="${esc(f.seats)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtDay">${esc(tr("Billing Day"))}</label>
              <input id="obRtDay" type="text" inputmode="numeric" class="ob-input" data-ob-rf-field="billing_day" value="${esc(f.billing_day)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obRtDue">${esc(tr("Next Due Date"))}</label>
              <input id="obRtDue" type="text" class="ob-input" data-ob-rf-field="next_due_date" value="${esc(f.next_due_date)}">
            </div>
          </div>
        </div>
        <div class="ob-dialog-foot">
          <button type="button" class="ob-btn" data-ob-close="1">${esc(tr("Close"))}</button>
          <button type="button" class="ob-btn primary" id="obSaveRetainerBtn" ${st.retainerBusy?"disabled":""}>${esc(tr("Save Retainer"))}</button>
        </div>
      </div>
    </div>`}function renderFeeModalHtml(){if(!st.feeModalOpen||!st.feePayment)return"";const gross=Number(st.feePayment.amount_minor||0);const feeMinor=parseUsdToMinor(st.feeUsdInput);const netPreview=Number.isInteger(feeMinor)&&feeMinor>=0&&feeMinor<=gross?gross-feeMinor:gross;return`<div class="ob-backdrop" id="obFeeModal">
      <div class="ob-dialog is-sm" role="dialog" aria-modal="true" aria-labelledby="obFeeTitle">
        <div class="modal-head">
          <h3 id="obFeeTitle">${esc(tr("Record Settled Gateway Fee"))}</h3>
          <button type="button" class="modal-close" data-ob-close="1" aria-label="${esc(tr("Close"))}">&times;</button>
        </div>
        <div class="ob-dialog-body">
          ${st.feeErr?`<div class="ob-err">${esc(st.feeErr)}</div>`:""}
          <div class="ob-summary-bar">
            <span>${esc(tr("Gross Settled"))}: <strong data-mono-ok="1">${esc(fmtUsdMinor(gross))}</strong></span>
            <span>${esc(tr("Net Settled"))}: <strong id="obFeeNetPreview" data-mono-ok="1">${esc(fmtUsdMinor(netPreview))}</strong></span>
          </div>
          <div class="ob-form-grid">
            <div class="ob-field">
              <label class="ob-field-label" for="obFeeUsd">${esc(tr("Gateway Fee (USD)"))}</label>
              <input id="obFeeUsd" type="text" inputmode="decimal" class="ob-input" value="${esc(st.feeUsdInput)}">
            </div>
            <div class="ob-field">
              <label class="ob-field-label" for="obFeeNote">${esc(tr("Fee Note"))}</label>
              <input id="obFeeNote" type="text" class="ob-input" value="${esc(st.feeNoteInput)}" placeholder="${esc(tr("Bank or gateway statement"))}">
            </div>
          </div>
        </div>
        <div class="ob-dialog-foot">
          <button type="button" class="ob-btn" data-ob-close="1">${esc(tr("Close"))}</button>
          <button type="button" class="ob-btn primary" id="obSaveFeeBtn" ${st.feeBusy?"disabled":""}>${esc(tr("Save Fee"))}</button>
        </div>
      </div>
    </div>`}function renderModalsDom(){const host=document.getElementById("obModalPortalHost")||(st.issueOpen||st.inspectId||st.retainerModalOpen||st.feeModalOpen?ensureModalHost():null);if(!host)return;host.innerHTML=renderIssueModalHtml()+renderInspectDrawerHtml()+renderRetainerModalHtml()+renderFeeModalHtml()}function findPaymentById(pid){for(const inv of st.invoices||[]){if(inv.latest_payment&&inv.latest_payment.id===pid)return inv.latest_payment}if(st.inspectDetail&&Array.isArray(st.inspectDetail.payments)){const hit=st.inspectDetail.payments.find(p=>p.id===pid);if(hit)return hit}return null}let _wired=false;function wireEventsOnce(){if(_wired)return;_wired=true;document.addEventListener("click",async ev=>{const t=ev.target&&ev.target.closest?ev.target:null;if(!t)return;if(t.closest("[data-ob-close]")){closeAllModals();return}if(t.id==="obIssueBtn"){openIssueModal();return}if(t.id==="obRetainerBtn"){openRetainerModal();return}if(t.id==="obRefreshBtn"){refreshOverview(true);return}if(t.id==="obClientsRefreshBtn"){refreshWorkspaces(true);return}if(t.id==="obOpenClientsBtn"){if(window.MFG_ENTERPRISE&&typeof window.MFG_ENTERPRISE.setView==="function")window.MFG_ENTERPRISE.setView("owner_clients");return}if(t.id==="obOpenBillingBtn"){if(window.MFG_ENTERPRISE&&typeof window.MFG_ENTERPRISE.setView==="function")window.MFG_ENTERPRISE.setView("owner_billing");return}const launchBtn=t.closest("[data-ob-launch-client]");if(launchBtn){const lSlug=launchBtn.getAttribute("data-ob-launch-client")||"";const lTarget=launchBtn.getAttribute("data-ob-launch-target")||"overview";launchClientWorkspace(lSlug,lTarget);return}const billSlugBtn=t.closest("[data-ob-client-billing]");if(billSlugBtn){st.section="invoices";st.tenantFilter=billSlugBtn.getAttribute("data-ob-client-billing")||"";if(window.MFG_ENTERPRISE&&typeof window.MFG_ENTERPRISE.setView==="function")window.MFG_ENTERPRISE.setView("owner_billing");return}const secBtn=t.closest("[data-ob-sec]");if(secBtn){st.section=secBtn.getAttribute("data-ob-sec")||"invoices";rerenderMain();return}const fltBtn=t.closest("[data-ob-filter]");if(fltBtn){st.filterStatus=fltBtn.getAttribute("data-ob-filter")||"all";rerenderMain();return}const tenBtn=t.closest("[data-ob-tenant]");if(tenBtn){const sl=tenBtn.getAttribute("data-ob-tenant")||"";st.tenantFilter=st.tenantFilter===sl?"":sl;rerenderMain();return}const inspBtn=t.closest("[data-ob-inspect]");if(inspBtn){openInspectDrawer(inspBtn.getAttribute("data-ob-inspect"));return}const copyBtn=t.closest("[data-ob-copy]");if(copyBtn){const u=copyBtn.getAttribute("data-ob-copy")||"";if(u&&navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(u).catch(()=>{});copyBtn.textContent=tr("Link Copied");window.setTimeout(()=>{copyBtn.textContent=tr("Copy Link")},1800)}return}const draftBtn=t.closest("[data-ob-send-draft]");if(draftBtn){if(st.retainerActionBusy)return;const id=draftBtn.getAttribute("data-ob-send-draft");st.retainerActionBusy=`draft:${id}`;try{await apiRequest(`/invoices/${encodeURIComponent(id)}/send-draft`,{method:"POST",body:{send_email:true}});await refreshOverview(true)}catch(err){st.error=err?.message||"Error";rerenderMain()}finally{st.retainerActionBusy=""}return}const feeBtn=t.closest("[data-ob-open-fee]");if(feeBtn){const pid=feeBtn.getAttribute("data-ob-open-fee");const pay=findPaymentById(pid);if(pay)openFeeModal(pay);return}const convBtn=t.closest("[data-ob-convert-lead]");if(convBtn){const lid=Number(convBtn.getAttribute("data-ob-convert-lead"));const ld=(st.leads||[]).find(x=>Number(x.id)===lid);if(ld){const ct=String(ld.contact||"");const emMatch=/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(ct);const phMatch=/\+?\d[\d\s-]{6,}/.exec(ct);openIssueModal({lead_id:ld.id,client_name:ld.full_name||"",client_company:ld.company_name||"",client_email:emMatch?emMatch[0]:"",client_phone:phMatch?phMatch[0].trim():"",scope_ind:ld.industry||"manufacturing",scope_scale:["1","2","3"].includes(String(ld.scale))?String(ld.scale):"2",lang:ld.lang||"en",notes:ld.notes||""})}return}const rIssue=t.closest("[data-ob-ret-issue]");if(rIssue){if(st.retainerActionBusy)return;const rid=rIssue.getAttribute("data-ob-ret-issue");st.retainerActionBusy=`issue:${rid}`;try{await apiRequest(`/retainers/${encodeURIComponent(rid)}/issue-now`,{method:"POST",body:{send_email:true}});await refreshOverview(true)}catch(err){st.error=err?.message||"Error";rerenderMain()}finally{st.retainerActionBusy=""}return}const rPause=t.closest("[data-ob-ret-pause]");if(rPause){if(st.retainerActionBusy)return;const rid=rPause.getAttribute("data-ob-ret-pause");st.retainerActionBusy=`pause:${rid}`;try{await apiRequest(`/retainers/${encodeURIComponent(rid)}/pause`,{method:"POST",body:{}});await refreshOverview(true)}catch(e){st.error=e.message;rerenderMain()}finally{st.retainerActionBusy=""}return}const rResume=t.closest("[data-ob-ret-resume]");if(rResume){if(st.retainerActionBusy)return;const rid=rResume.getAttribute("data-ob-ret-resume");st.retainerActionBusy=`resume:${rid}`;try{await apiRequest(`/retainers/${encodeURIComponent(rid)}/resume`,{method:"POST",body:{}});await refreshOverview(true)}catch(e){st.error=e.message;rerenderMain()}finally{st.retainerActionBusy=""}return}const rCanc=t.closest("[data-ob-ret-cancel]");if(rCanc){if(st.retainerActionBusy)return;const rid=rCanc.getAttribute("data-ob-ret-cancel");const now=Date.now();if(st.retainerCancelArmedId!==rid){st.retainerCancelArmedId=rid;st.retainerCancelArmedAt=now;window.setTimeout(()=>{if(st.retainerCancelArmedId===rid)rerenderMain()},470);rerenderMain();return}if(now-st.retainerCancelArmedAt<450)return;st.retainerCancelArmedId="";st.retainerActionBusy=`cancel:${rid}`;try{await apiRequest(`/retainers/${encodeURIComponent(rid)}/cancel`,{method:"POST",body:{}},tr("Cancel Retainer"));await refreshOverview(true)}catch(e){st.error=e.message;rerenderMain()}finally{st.retainerActionBusy=""}return}if(st.issueForm){const elTen=t.closest("[data-ob-if-tenant]");if(elTen){st.issueForm.tenant_slug=elTen.getAttribute("data-ob-if-tenant")||"";renderModalsDom();return}const elLang=t.closest("[data-ob-if-lang]");if(elLang){st.issueForm.lang=elLang.getAttribute("data-ob-if-lang")||"en";renderModalsDom();return}const elPm=t.closest("[data-ob-if-pmode]");if(elPm){st.issueForm.pricing_mode=elPm.getAttribute("data-ob-if-pmode")||"scope";renderModalsDom();return}const elSc=t.closest("[data-ob-if-scale]");if(elSc){st.issueForm.scope_scale=elSc.getAttribute("data-ob-if-scale")||"2";renderModalsDom();return}const elMod=t.closest("[data-ob-if-mod]");if(elMod){const mid=elMod.getAttribute("data-ob-if-mod");if(mid&&mid!=="core"){const has=st.issueForm.scope_mods.includes(mid);st.issueForm.scope_mods=has?st.issueForm.scope_mods.filter(x=>x!==mid):[...st.issueForm.scope_mods,mid];renderModalsDom()}return}const elRm=t.closest("[data-ob-if-rmode]");if(elRm){st.issueForm.rails_mode=elRm.getAttribute("data-ob-if-rmode")||"auto";renderModalsDom();return}const elMr=t.closest("[data-ob-if-mrail]");if(elMr){const rid=elMr.getAttribute("data-ob-if-mrail");if(rid&&rid!=="whish_transfer"){const has=st.issueForm.manual_rails.includes(rid);st.issueForm.manual_rails=has?st.issueForm.manual_rails.filter(x=>x!==rid):[...st.issueForm.manual_rails,rid];renderModalsDom()}return}const elCf=t.closest("[data-ob-if-cfee]");if(elCf){st.issueForm.include_card_fee=elCf.getAttribute("data-ob-if-cfee")==="1";renderModalsDom();return}const elTx=t.closest("[data-ob-if-tax]");if(elTx){st.issueForm.tax_enabled=elTx.getAttribute("data-ob-if-tax")==="1";renderModalsDom();return}const elCcy=t.closest("[data-ob-if-ccy]");if(elCcy){const c=elCcy.getAttribute("data-ob-if-ccy")||"";st.issueForm.display_currency=c;st.issueForm.display_fx_rate=c?DISPLAY_CURRENCY_RATES[c]||"":"";renderModalsDom();return}const elEm=t.closest("[data-ob-if-email]");if(elEm){st.issueForm.send_email=elEm.getAttribute("data-ob-if-email")==="1";renderModalsDom();return}if(t.id==="obAddLineBtn"){st.issueForm.items.push({title:"",qty:"1",unitUsd:"250.00"});renderModalsDom();return}const delLine=t.closest("[data-ob-line-del]");if(delLine&&st.issueForm.items.length>1){st.issueForm.items.splice(Number(delLine.getAttribute("data-ob-line-del")),1);renderModalsDom();return}}if(t.id==="obSaveDraftBtn"){submitIssue(true);return}if(t.id==="obSubmitIssueBtn"){submitIssue(false);return}if(t.id==="obSaveRetainerBtn"){submitRetainer();return}if(t.id==="obSaveFeeBtn"){submitFee();return}if(t.id==="obConfirmPayBtn"&&st.inspectId){if(st.retainerActionBusy)return;st.retainerActionBusy="confirm";try{st.inspectError="";await apiRequest(`/invoices/${encodeURIComponent(st.inspectId)}/confirm-payment`,{method:"POST",body:{note:st.confirmNote.trim()}},tr("Confirm Whish Payment"));await refreshOverview(true)}catch(err){st.inspectError=err?.message||"Error";renderModalsDom()}finally{st.retainerActionBusy=""}return}if(t.id==="obRejectPayBtn"&&st.inspectId){if(st.retainerActionBusy)return;st.retainerActionBusy="reject";try{st.inspectError="";await apiRequest(`/invoices/${encodeURIComponent(st.inspectId)}/reject-payment`,{method:"POST",body:{reason:st.rejectReason.trim()}},tr("Reject Proof"));await refreshOverview(true)}catch(err){st.inspectError=err?.message||"Error";renderModalsDom()}finally{st.retainerActionBusy=""}return}if(t.id==="obResendReceiptBtn"&&st.inspectId){if(st.retainerActionBusy)return;st.retainerActionBusy="resend";try{st.inspectError="";await apiRequest(`/invoices/${encodeURIComponent(st.inspectId)}/resend-receipt`,{method:"POST",body:{}});await refreshOverview(true)}catch(err){st.inspectError=err?.message||"Error";renderModalsDom()}finally{st.retainerActionBusy=""}return}if(t.id==="obRotateTokenBtn"&&st.inspectId){if(st.retainerActionBusy)return;st.retainerActionBusy="rotate";try{st.inspectError="";await apiRequest(`/invoices/${encodeURIComponent(st.inspectId)}/rotate-token`,{method:"POST",body:{}},tr("Rotate Pay Link"));await refreshOverview(true)}catch(err){st.inspectError=err?.message||"Error";renderModalsDom()}finally{st.retainerActionBusy=""}return}if(t.id==="obVoidBtn"&&st.inspectId){if(st.retainerActionBusy)return;const invId=st.inspectId;const now=Date.now();if(st.voidArmedInvId!==invId){st.voidArmedInvId=invId;st.voidArmedAt=now;window.setTimeout(()=>{if(st.voidArmedInvId===invId)renderModalsDom()},470);renderModalsDom();return}if(now-st.voidArmedAt<450)return;st.voidArmedInvId="";st.retainerActionBusy="void";try{st.inspectError="";await apiRequest(`/invoices/${encodeURIComponent(invId)}/void`,{method:"POST",body:{reason:st.voidReason.trim()}},tr("Void Invoice"));await refreshOverview(true)}catch(err){st.inspectError=err?.message||"Error";renderModalsDom()}finally{st.retainerActionBusy=""}}});document.addEventListener("input",ev=>{const t=ev.target;if(!t)return;if(t.id==="obSearchInput"){st.searchQuery=t.value||"";rerenderMain();const nextInp=document.getElementById("obSearchInput");if(nextInp){nextInp.focus();try{nextInp.setSelectionRange(st.searchQuery.length,st.searchQuery.length)}catch(_){}}return}if(t.id==="obClientsSearchInput"){st.clientsSearch=t.value||"";rerenderMain();const nextInp=document.getElementById("obClientsSearchInput");if(nextInp){nextInp.focus();try{nextInp.setSelectionRange(st.clientsSearch.length,st.clientsSearch.length)}catch(_){}}return}if(t.id==="obConfirmNote"){st.confirmNote=t.value||"";return}if(t.id==="obRejectReason"){st.rejectReason=t.value||"";return}if(t.id==="obVoidReason"){st.voidReason=t.value||"";return}if(t.id==="obFeeUsd"){st.feeUsdInput=t.value||"";const pv=document.getElementById("obFeeNetPreview");if(pv&&st.feePayment){const gross=Number(st.feePayment.amount_minor||0);const fm=parseUsdToMinor(st.feeUsdInput);pv.textContent=fmtUsdMinor(Number.isInteger(fm)&&fm>=0&&fm<=gross?gross-fm:gross)}return}if(t.id==="obFeeNote"){st.feeNoteInput=t.value||"";return}const ifFld=t.getAttribute&&t.getAttribute("data-ob-if-field");if(ifFld&&st.issueForm){st.issueForm[ifFld]=t.value||"";return}const rfFld=t.getAttribute&&t.getAttribute("data-ob-rf-field");if(rfFld&&st.retainerForm){st.retainerForm[rfFld]=t.value||"";return}if(st.issueForm&&t.hasAttribute("data-ob-line-title")){const i=Number(t.getAttribute("data-ob-line-title"));if(st.issueForm.items[i])st.issueForm.items[i].title=t.value||""}else if(st.issueForm&&t.hasAttribute("data-ob-line-qty")){const i=Number(t.getAttribute("data-ob-line-qty"));if(st.issueForm.items[i])st.issueForm.items[i].qty=t.value||""}else if(st.issueForm&&t.hasAttribute("data-ob-line-usd")){const i=Number(t.getAttribute("data-ob-line-usd"));if(st.issueForm.items[i])st.issueForm.items[i].unitUsd=t.value||""}});document.addEventListener("keydown",ev=>{if(ev.key==="Escape"&&(st.issueOpen||st.inspectId||st.retainerModalOpen||st.feeModalOpen)){closeAllModals()}})}wireEventsOnce();window.MFG_OWNER_BILLING={render:renderStudio,renderWorkspaces:renderWorkspacesStudio,refresh:refreshOverview,refreshWorkspaces,launchClientWorkspace,getNavBadge(){const n=Number(st.summary&&st.summary.funnel&&st.summary.funnel.pending_verification||0);return n>0?{text:`${n} Slip${n===1?"":"s"}`,cls:"warn",targetView:"owner_billing"}:null},getState:()=>st,leadComposedLink,openIssueModalForAudit(){closeAllModals();openIssueModal({client_name:"Audit Client",client_company:"Audit Corp",tenant_slug:"client-demo"})},openInspectDrawerForAudit(){closeAllModals();const firstInv=st.invoices&&st.invoices[0]||{id:"inv_audit_1",invoice_number:"ISB-2026-9999",client_name:"Audit Client",client_company:"Audit Corp",status:"pending_verification",total_minor:3e5,payUrl:"http://127.0.0.1/pay/isbpay_audit"};st.inspectId=firstInv.id;st.inspectLoading=false;st.inspectDetail={invoice:firstInv,payments:[{id:"pay_audit_1",status:"pending_verification",rail:"whish_transfer",amount_minor:3e5,reference_code:"WH-101",sender_phone:"+96170123456",has_proof:false}],events:[{event_type:"invoice_created",actor:"owner",created_at:new Date().toISOString()}]};renderModalsDom()},openRetainerModalForAudit(){closeAllModals();openRetainerModal({client_name:"Audit Client",client_company:"Audit Corp",tenant_slug:"client-demo"})},openFeeModalForAudit(){closeAllModals();openFeeModal({id:"pay_audit_fee",amount_minor:1e5,gateway_fee_minor:3014,rail:"stripe",status:"succeeded"})},closeAllModals}})();
