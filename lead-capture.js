/* Lead Capture + User Tracking for Camelback Home Group */
(function(){
  var CONFIG = { pageViewThreshold: 2, listingClickThreshold: 2, enabled: true };
  if(typeof window.CHG_LEAD_CAPTURE_ENABLED !== 'undefined') CONFIG.enabled = window.CHG_LEAD_CAPTURE_ENABLED;

  function gs(k,d){ try{var v=localStorage.getItem('chg_'+k);return v?JSON.parse(v):d}catch(e){return d} }
  function ss(k,v){ try{localStorage.setItem('chg_'+k,JSON.stringify(v))}catch(e){} }

  var user = gs('user',null);
  var stats = gs('stats',{pageViews:0,listingClicks:0,viewedListings:[],viewedPrices:[],viewedCities:{},lastVisit:null,sessions:0});
  // Use sessionStorage so popup comes back each new session (not localStorage)
  var popupDismissed = false;
  try { popupDismissed = JSON.parse(sessionStorage.getItem('chg_popupDismissed')) || false; } catch(e){}
  stats.pageViews++; stats.sessions=(stats.sessions||0)+(gs('lastPage','')!==location.pathname?1:0); stats.lastVisit=new Date().toISOString(); ss('stats',stats); ss('lastPage',location.pathname);

  // checkThreshold is called at the end of the script AND on window load
  window.addEventListener('load',function(){
    setTimeout(function(){checkThreshold()},800);
    // For registered users: record site visit + sync favorites from CRM (once per session)
    if(knownEmail())pushToCRM({action:'siteVisit',email:knownEmail(),url:location.href});
    if(user&&user.email){
      // Sync favorites from server once per session
      var synced=false;try{synced=sessionStorage.getItem('chg_favSynced')==='1'}catch(e){}
      if(!synced){
        restoreFavoritesFromCRM(function(){
          try{sessionStorage.setItem('chg_favSynced','1')}catch(e){}
          renderAccountNav();
        });
      }
    }
  });

  // A visitor who gave an email but never finished signing up is tracked, without being logged in
  function knownEmail(){
    return (user&&user.email)||gs('partialEmail','');
  }

  // Sends to the CRM for known visitors. Anonymous browsing stays in this browser
  // and only reaches the CRM if the visitor later gives us their email.
  function trackEvent(ev){
    if(knownEmail()){ev.email=knownEmail();pushToCRM(ev);return}
    var pending=gs('pending',[]);
    ev.at=new Date().toISOString();
    pending.push(ev);
    if(pending.length>50)pending=pending.slice(-50);
    ss('pending',pending);
  }

  // Hands over anonymous browsing for a form to send along with the visitor's email
  window.chgTakeBrowsing=function(){
    var pending=gs('pending',[]);
    ss('pending',[]);
    return pending;
  };

  function sendBrowsing(email){
    var events=window.chgTakeBrowsing();
    if(events.length)pushToCRM({action:'trackBatch',email:email,events:events});
  }

  function once(key){
    try{
      if(sessionStorage.getItem(key))return false;
      sessionStorage.setItem(key,'1');
    }catch(e){}
    return true;
  }

  // Called by property.html, so shared links and links from Kathy count as well as card clicks
  window.chgTrackPropertyView=function(listing){
    var id=String(listing.id);
    if(stats.viewedListings.indexOf(id)===-1)recordListingStats(id,listing.price,listing.city);
    if(!once('chg_view_'+id))return;
    trackEvent({action:'propertyView',mlsNumber:listing.mlsNumber||'',propertyId:id,price:listing.price,city:listing.city,address:listing.address,partnerLink:location.href});
    if(user&&user.email){
      var analytics=chgGetAnalytics();
      var updateData={
        action:'update',
        email:user.email,
        shortSummary:analytics.totalViews+' properties viewed | Avg '+formatP(analytics.avgPrice)+
          ' | Range '+formatP(analytics.minPrice)+'-'+formatP(analytics.maxPrice)+' | Top: '+analytics.topCity
      };
      if(analytics.minPrice>0) updateData.minPrice=analytics.minPrice;
      if(analytics.maxPrice>0) updateData.maxPrice=analytics.maxPrice;
      pushToCRM(updateData);
    }
    checkThreshold();
  };

  // Called by neighborhoods.html when an area or typed search loads its listings
  window.chgTrackSearch=function(query,filters){
    if(!query)return;
    var clean={};
    for(var k in filters||{}){clean[k]=filters[k]}
    var key=JSON.stringify([query,clean]);
    var last='';try{last=sessionStorage.getItem('chg_lastSearch')||''}catch(e){}
    if(key===last)return;
    try{sessionStorage.setItem('chg_lastSearch',key)}catch(e){}
    trackEvent({action:'search',query:query,filters:clean});
  };

  // Track a listing click with price and city data
  window.chgTrackListingClick=function(id,price,city,mlsNumber){
    recordListingStats(id,price,city);
    checkThreshold();
  };

  function recordListingStats(id,price,city){
    stats.listingClicks++;
    if(id&&stats.viewedListings.indexOf(id)===-1){
      stats.viewedListings.push(id);
      if(stats.viewedListings.length>100)stats.viewedListings=stats.viewedListings.slice(-100);
    }
    if(price&&price>0){
      stats.viewedPrices.push(price);
      if(stats.viewedPrices.length>100)stats.viewedPrices=stats.viewedPrices.slice(-100);
    }
    if(city){
      stats.viewedCities=stats.viewedCities||{};
      stats.viewedCities[city]=(stats.viewedCities[city]||0)+1;
    }
    ss('stats',stats);
  }

  function formatP(n){if(!n||n===0)return'N/A';if(n>=1000000)return'$'+(n/1000000).toFixed(1)+'M';if(n>=1000)return'$'+(n/1000).toFixed(0)+'K';return'$'+n}

  // Get user analytics
  function chgGetAnalytics(){
    var prices=stats.viewedPrices||[];
    var cities=stats.viewedCities||{};
    var topCity='';var topCount=0;
    for(var c in cities){if(cities[c]>topCount){topCount=cities[c];topCity=c}}
    var sorted=prices.slice().sort(function(a,b){return a-b});
    return{
      totalViews:stats.listingClicks,
      uniqueListings:stats.viewedListings.length,
      avgPrice:prices.length?Math.round(prices.reduce(function(a,b){return a+b},0)/prices.length):0,
      medianPrice:sorted.length?sorted[Math.floor(sorted.length/2)]:0,
      minPrice:sorted.length?sorted[0]:0,
      maxPrice:sorted.length?sorted[sorted.length-1]:0,
      topCity:topCity||'N/A',
      citiesViewed:cities,
      totalSessions:stats.sessions||1,
      totalPageViews:stats.pageViews
    };
  }
  window.chgGetAnalytics=chgGetAnalytics;

  // ---- FAVORITES ----
  var favorites = gs('favorites',{});

  window.chgIsFavorite=function(id){return !!favorites[id]};

  function saveListingToCRM(id,fav){
    pushToCRM({action:'saveListing',email:user.email,mlsNumber:fav.mlsNumber||String(id),propertyId:String(id),price:fav.price,city:fav.city,address:fav.address});
  }

  window.chgToggleFavorite=function(id,price,city,address,mlsNumber){
    if(!user||!user.email){showPopup();return false}
    if(favorites[id]){
      var removed=favorites[id];
      delete favorites[id];
      ss('favorites',favorites);
      pushToCRM({action:'removeListing',email:user.email,mlsNumber:removed.mlsNumber||String(id),propertyId:String(id)});
      syncSummaryToCRM();
      document.querySelectorAll('[data-fav-id="'+id+'"]').forEach(function(el){el.classList.remove('chg-fav-active')});
      return false;
    } else {
      favorites[id]={price:price||0,city:city||'',address:address||'',mlsNumber:mlsNumber||'',savedAt:new Date().toISOString()};
      ss('favorites',favorites);
      saveListingToCRM(id,favorites[id]);
      syncSummaryToCRM();
      document.querySelectorAll('[data-fav-id="'+id+'"]').forEach(function(el){el.classList.add('chg-fav-active')});
      return true;
    }
  };

  window.chgGetFavorites=function(){return favorites};
  window.chgGetFavoriteCount=function(){return Object.keys(favorites).length};

  // Refresh the browsing summary on the lead record
  function syncSummaryToCRM(){
    if(!user||!user.email) return;
    var a=chgGetAnalytics();
    var favCount=Object.keys(favorites).length;
    var favPrices=[];
    for(var fid in favorites){if(favorites[fid].price>0)favPrices.push(favorites[fid].price)}
    var favAvg=favPrices.length?Math.round(favPrices.reduce(function(a,b){return a+b},0)/favPrices.length):0;

    pushToCRM({
      action:'update',email:user.email,
      shortSummary:a.totalViews+' viewed | '+favCount+' saved | Avg '+formatP(a.avgPrice)+
        ' | Fav avg '+formatP(favAvg)+' | Range '+formatP(a.minPrice)+'-'+formatP(a.maxPrice)+' | Top: '+a.topCity
    });
  }

  // Restore favorites from the CRM. The server is the source of truth, so a
  // removal on one device sticks everywhere.
  function restoreFavoritesFromCRM(callback){
    if(!user||!user.email){if(callback)callback();return}
    fetch('/.netlify/functions/lead',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'getLead',email:user.email})})
    .then(function(r){return r.json()})
    .then(function(j){
      if(j&&j.data&&j.data.firstName){user.firstName=j.data.firstName;user.lastName=j.data.lastName||'';ss('user',user)}
      // A lead that isn't in Supabase yet comes back as data:null; anything else
      // without a favorites map means the lookup failed, so keep the local copy
      var restored=j&&j.data?j.data.favorites:(j&&j.crm==='supabase'?{}:null);
      if(restored&&typeof restored==='object'){
        // First run after the Sierra migration: this browser's favorites may only exist here
        if(!gs('favMigrated',false)){
          for(var k in favorites){
            if(!restored[k]){restored[k]=favorites[k];saveListingToCRM(k,favorites[k])}
          }
          ss('favMigrated',true);
        }
        favorites=restored;
        ss('favorites',favorites);
        console.log('[CHG] Restored '+Object.keys(favorites).length+' favorites from CRM');
      }
      if(callback)callback();
    })
    .catch(function(){if(callback)callback()});
  }

  // Inject favorite button styles
  var favStyle=document.createElement('style');
  favStyle.textContent='.chg-fav-btn{position:absolute;top:8px;right:8px;z-index:5;width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,0.85);border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:1.1rem;color:#c4b8a8;transition:all 0.25s;box-shadow:0 1px 4px rgba(0,0,0,0.12);backdrop-filter:blur(4px)}'+
    '.chg-fav-btn:hover{color:#cc624c;transform:scale(1.15)}'+
    '.chg-fav-btn.chg-fav-active{color:#cc624c}'+
    '.chg-fav-btn.chg-fav-active::after{content:"";position:absolute;inset:0;border-radius:50%;animation:chgFavPop 0.35s ease-out}'+
    '@keyframes chgFavPop{0%{box-shadow:0 0 0 0 rgba(204,98,76,0.4)}100%{box-shadow:0 0 0 12px rgba(204,98,76,0)}}'+
    '.chg-fav-inline{background:none;border:none;cursor:pointer;font-size:1rem;color:#c4b8a8;padding:4px 8px;transition:color 0.25s}'+
    '.chg-fav-inline:hover,.chg-fav-inline.chg-fav-active{color:#cc624c}';
  document.head.appendChild(favStyle);

  window.chgGetUser=function(){return user};
  window.chgCheckLead=function(){
    if(!user||!user.email){console.log('[CHG] No registered user');return}
    fetch('/.netlify/functions/lead',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'getLead',email:user.email})})
    .then(function(r){return r.json()})
    .then(function(j){console.log('[CHG] CRM lead data:',JSON.stringify(j,null,2))})
    .catch(function(e){console.warn('[CHG] error:',e)})
  };
  window.chgLogout=function(){
    user=null;ss('user',null);ss('partialEmail','');
    favorites={};ss('favorites',{});
    try{sessionStorage.removeItem('chg_popupDismissed')}catch(e){}
    stats={pageViews:0,listingClicks:0,viewedListings:[],viewedPrices:[],viewedCities:{},lastVisit:null,sessions:0};ss('stats',stats);
    renderAccountNav();
    location.reload();
  };
  window.chgShowSignup=function(){showPopup()};
  window.chgShowLogin=function(){
    showPopup();
    setTimeout(function(){
      var toLogin=document.getElementById('chgToLogin');
      if(toLogin) toLogin.click();
    },100);
  };

  // ---- NAV ACCOUNT UI ----
  function renderAccountNav(){
    var navLinks=document.getElementById('navLinks');
    if(!navLinks) return;
    var existing=document.getElementById('chgNavAccount');
    if(existing) existing.remove();

    var wrap=document.createElement('div');
    wrap.id='chgNavAccount';
    wrap.style.cssText='position:relative;margin-left:8px';

    if(user&&user.email){
      var name=user.firstName||(user.email.split('@')[0]);
      var favCount=Object.keys(favorites).length;
      wrap.innerHTML='<button id="chgNavBtn" style="display:flex;align-items:center;gap:6px;background:none;border:1px solid rgba(255,255,255,0.3);border-radius:20px;padding:6px 14px 6px 10px;cursor:pointer;color:#fff;font-family:var(--font-sans);font-size:0.88rem;font-weight:400;letter-spacing:0.02em;transition:all 0.25s">'+
        '<span style="width:26px;height:26px;border-radius:50%;background:var(--gold);display:flex;align-items:center;justify-content:center;font-size:0.8rem;font-weight:600;color:#fff">'+name.charAt(0).toUpperCase()+'</span>'+
        name+
        '</button>'+
        '<div id="chgNavDrop" style="display:none;position:absolute;top:calc(100% + 8px);right:0;background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,0.18);min-width:200px;overflow:hidden;z-index:2000">'+
          '<div style="padding:16px 18px 12px;border-bottom:1px solid #f0ece6">'+
            '<div style="font-weight:500;color:#162d38;font-size:0.95rem">'+(user.firstName?(user.firstName+' '+(user.lastName||'')):user.email)+'</div>'+
            '<div style="font-size:0.8rem;color:#6a8290;margin-top:2px">'+user.email+'</div>'+
          '</div>'+
          '<a href="neighborhoods.html?favorites=1" style="display:flex;align-items:center;gap:10px;padding:12px 18px;color:#162d38;font-size:0.9rem;transition:background 0.15s">'+
            '<span style="color:#cc624c">&#9829;</span> My Favorites'+(favCount?' <span style="margin-left:auto;background:#f2ddd7;color:#cc624c;font-size:0.75rem;font-weight:600;padding:2px 8px;border-radius:10px">'+favCount+'</span>':'')+
          '</a>'+
          '<button id="chgNavLogout" style="display:flex;align-items:center;gap:10px;padding:12px 18px;width:100%;background:none;border:none;border-top:1px solid #f0ece6;color:#6a8290;font-family:var(--font-sans);font-size:0.9rem;cursor:pointer;transition:background 0.15s">'+
            '&#x2192; Log Out'+
          '</button>'+
        '</div>';
      navLinks.appendChild(wrap);

      var btn=document.getElementById('chgNavBtn');
      var drop=document.getElementById('chgNavDrop');
      btn.addEventListener('click',function(e){
        e.stopPropagation();
        drop.style.display=drop.style.display==='none'?'block':'none';
      });
      document.addEventListener('click',function(){drop.style.display='none'});
      drop.querySelectorAll('a').forEach(function(a){a.addEventListener('mouseenter',function(){a.style.background='#faf8f5'});a.addEventListener('mouseleave',function(){a.style.background=''})});
      document.getElementById('chgNavLogout').addEventListener('click',function(){window.chgLogout()});
      document.getElementById('chgNavLogout').addEventListener('mouseenter',function(){this.style.background='#faf8f5'});
      document.getElementById('chgNavLogout').addEventListener('mouseleave',function(){this.style.background=''});
    } else {
      wrap.innerHTML='<button id="chgNavSignIn" style="display:flex;align-items:center;gap:6px;background:none;border:1px solid rgba(255,255,255,0.3);border-radius:20px;padding:8px 16px;cursor:pointer;color:#fff;font-family:var(--font-sans);font-size:0.88rem;font-weight:400;letter-spacing:0.02em;transition:all 0.25s">'+
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'+
        'Sign In</button>';
      navLinks.appendChild(wrap);
      document.getElementById('chgNavSignIn').addEventListener('click',function(){window.chgShowLogin()});
    }
  }

  // Inject nav account styles
  favStyle.textContent+=
    '#chgNavBtn:hover{border-color:rgba(255,255,255,0.6);background:rgba(255,255,255,0.08)}'+
    '#chgNavSignIn:hover{border-color:rgba(255,255,255,0.6);background:rgba(255,255,255,0.08)}';

  // Render account nav on DOM ready
  if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',renderAccountNav)}
  else{renderAccountNav()}

  function pushToCRM(d){
    fetch('/.netlify/functions/lead',{method:'POST',headers:{'Content-Type':'application/json'},keepalive:true,body:JSON.stringify(d)})
    .then(function(r){return r.json()})
    .then(function(j){console.log('[CHG CRM] '+d.action+':',j)})
    .catch(function(e){console.warn('[CHG CRM] error:',e)})
  }

  function checkThreshold(){
    console.log('[CHG] checkThreshold:', {enabled:CONFIG.enabled, user:!!user, dismissed:popupDismissed, pageViews:stats.pageViews, clicks:stats.listingClicks});
    if(!CONFIG.enabled||user||popupDismissed)return;
    if(stats.pageViews>=CONFIG.pageViewThreshold||stats.listingClicks>=CONFIG.listingClickThreshold){
      console.log('[CHG] Showing popup!');
      setTimeout(showPopup,500);
    }
  }

  // Confetti
  function spawnConfetti(container,count,big){
    var colors=['#cc624c','#1f4e60','#d97965','#f2ddd7','#B8922A','#2d6b80'];
    for(var i=0;i<count;i++){
      var c=document.createElement('div');
      var sz=big?(Math.random()*10+6):(Math.random()*6+4);
      var x=Math.random()*100;
      var dur=Math.random()*1+0.8;
      var delay=Math.random()*0.3;
      var rot=Math.random()*360;
      c.style.cssText='position:absolute;top:-10px;left:'+x+'%;width:'+sz+'px;height:'+sz+'px;background:'+colors[Math.floor(Math.random()*colors.length)]+';border-radius:'+(Math.random()>0.5?'50%':'2px')+';opacity:0.9;animation:chgConfettiFall '+dur+'s ease-out '+delay+'s forwards;transform:rotate('+rot+'deg)';
      container.appendChild(c);
      setTimeout(function(el){el.remove()}.bind(null,c),(dur+delay)*1000+100);
    }
  }

  // Inject confetti keyframes
  var style=document.createElement('style');
  style.textContent='@keyframes chgConfettiFall{0%{opacity:1;transform:translateY(0) rotate(0deg)}100%{opacity:0;transform:translateY(320px) rotate(720deg)}}';
  document.head.appendChild(style);

  // Text message consent. Texts need their own opt-in: unticked, optional, and worded here only.
  // The wording shown is sent with the form and kept as proof, so change it freely.
  var SMS_CONSENT='I agree to receive marketing and informational text messages, including automated and AI-assisted ones, from Camelback Home Group at the number I provided. '+
    'Consent is optional and not a condition of any purchase or service. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.';
  window.chgSmsConsentHtml=function(id){
    return '<label for="'+id+'" style="display:flex;gap:10px;align-items:flex-start;margin:0 0 16px;font:400 0.75rem/1.45 Jost,Helvetica,sans-serif;letter-spacing:0;text-transform:none;text-align:left;color:#3d5a68;cursor:pointer">'+
      '<input type="checkbox" id="'+id+'" style="flex:none;width:18px;height:18px;margin:1px 0 0;padding:0;accent-color:#cc624c;cursor:pointer">'+
      '<span>'+SMS_CONSENT+' See our <a href="/privacy.html" target="_blank" rel="noopener" style="color:#b04a35;text-decoration:underline">Privacy Policy</a> and '+
      '<a href="/privacy.html#texting" target="_blank" rel="noopener" style="color:#b04a35;text-decoration:underline">texting terms</a>.</span></label>';
  };
  // The wording they agreed to, or '' if the box isn't ticked
  window.chgSmsConsent=function(id){
    var box=document.getElementById(id);
    return box&&box.checked===true?SMS_CONSENT:'';
  };
  // Adds the box under the phone field of the page's client form
  document.querySelectorAll('form[name="contact"] input[type="tel"],#leadForm input[type="tel"],#valForm input[type="tel"]').forEach(function(phone){
    (phone.closest('.form-row')||phone.closest('.form-group')).insertAdjacentHTML('afterend',window.chgSmsConsentHtml('chgSmsForm'));
  });

  var popup=null, partialData={};

  function showPopup(){
    if(popup||user)return;
    var ov=document.createElement('div');
    ov.id='chgLeadOverlay';
    ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;font-family:Jost,Helvetica,sans-serif';

    ov.innerHTML='<div id="chgModal" style="background:#fff;width:100%;max-width:400px;padding:40px 36px;position:relative;box-shadow:0 16px 60px rgba(0,0,0,0.18);margin:16px;border-radius:20px;overflow:hidden">'+
      '<div id="chgConfettiZone" style="position:absolute;inset:0;pointer-events:none;overflow:hidden"></div>'+
      '<button id="chgX" style="position:absolute;top:14px;right:16px;background:none;border:none;font-size:1.5rem;color:#c4b8a8;cursor:pointer;z-index:2">&times;</button>'+
      '<div id="chgDots" style="display:flex;justify-content:center;gap:8px;margin-bottom:28px">'+
        '<div class="chgDot" style="width:10px;height:10px;border-radius:50%;background:#cc624c;transition:background 0.3s"></div>'+
        '<div class="chgDot" style="width:10px;height:10px;border-radius:50%;background:#e0d8cc;transition:background 0.3s"></div>'+
        '<div class="chgDot" style="width:10px;height:10px;border-radius:50%;background:#e0d8cc;transition:background 0.3s"></div>'+
      '</div>'+
      '<div id="chgS1">'+
        '<h3 style="font-family:Cormorant Garamond,Georgia,serif;font-size:1.6rem;color:#162d38;margin-bottom:6px;text-align:center">What\'s your name?</h3>'+
        '<p style="font-size:0.9rem;color:#6a8290;margin-bottom:24px;line-height:1.6;text-align:center">Create a free account to save listings and get personalized updates.</p>'+
        '<input id="chgName" type="text" placeholder="First Last" style="width:100%;font-family:Jost,sans-serif;font-size:1rem;padding:14px 16px;border:1px solid #e0d8cc;background:#faf8f5;color:#162d38;outline:none;border-radius:10px;margin-bottom:16px">'+
        '<button id="chgN1" style="width:100%;padding:15px;font-family:Jost,sans-serif;font-size:0.95rem;font-weight:500;letter-spacing:0.04em;background:#cc624c;color:#fff;border:none;cursor:pointer;border-radius:10px">Next</button>'+
        '<p style="font-size:0.82rem;color:#6a8290;margin-top:16px;text-align:center">Already have an account? <a id="chgToLogin" href="#" style="color:#cc624c;font-weight:500">Log In</a></p>'+
      '</div>'+
      '<div id="chgS2" style="display:none">'+
        '<h3 style="font-family:Cormorant Garamond,Georgia,serif;font-size:1.6rem;color:#162d38;margin-bottom:6px;text-align:center">What\'s your email?</h3>'+
        '<p style="font-size:0.9rem;color:#6a8290;margin-bottom:24px;line-height:1.6;text-align:center">We\'ll send you listing alerts and market updates.</p>'+
        '<input id="chgEmail" type="email" placeholder="you@example.com" style="width:100%;font-family:Jost,sans-serif;font-size:1rem;padding:14px 16px;border:1px solid #e0d8cc;background:#faf8f5;color:#162d38;outline:none;border-radius:10px;margin-bottom:16px">'+
        '<button id="chgN2" style="width:100%;padding:15px;font-family:Jost,sans-serif;font-size:0.95rem;font-weight:500;letter-spacing:0.04em;background:#cc624c;color:#fff;border:none;cursor:pointer;border-radius:10px">Next</button>'+
        '<button id="chgB2" style="width:100%;padding:12px;font-family:Jost,sans-serif;font-size:0.88rem;color:#6a8290;background:none;border:none;cursor:pointer;margin-top:4px">&larr; Back</button>'+
      '</div>'+
      '<div id="chgS3" style="display:none">'+
        '<h3 style="font-family:Cormorant Garamond,Georgia,serif;font-size:1.6rem;color:#162d38;margin-bottom:6px;text-align:center">Almost done!</h3>'+
        '<p style="font-size:0.9rem;color:#6a8290;margin-bottom:24px;line-height:1.6;text-align:center">Add your phone so an agent can reach you about properties you love.</p>'+
        '<input id="chgPhone" type="tel" placeholder="(480) 555-1234" style="width:100%;font-family:Jost,sans-serif;font-size:1rem;padding:14px 16px;border:1px solid #e0d8cc;background:#faf8f5;color:#162d38;outline:none;border-radius:10px;margin-bottom:16px">'+
        window.chgSmsConsentHtml('chgSmsPopup')+
        '<button id="chgSubmit" style="width:100%;padding:15px;font-family:Jost,sans-serif;font-size:0.95rem;font-weight:500;letter-spacing:0.04em;background:#cc624c;color:#fff;border:none;cursor:pointer;border-radius:10px">Create My Account</button>'+
        '<button id="chgB3" style="width:100%;padding:12px;font-family:Jost,sans-serif;font-size:0.88rem;color:#6a8290;background:none;border:none;cursor:pointer;margin-top:4px">&larr; Back</button>'+
        '<p style="font-size:0.72rem;color:#b0a898;margin-top:14px;text-align:center;line-height:1.4">By signing up, you agree to be contacted by Camelback Home Group.</p>'+
      '</div>'+
      '<div id="chgLogin" style="display:none">'+
        '<h3 style="font-family:Cormorant Garamond,Georgia,serif;font-size:1.6rem;color:#162d38;margin-bottom:6px;text-align:center">Welcome Back</h3>'+
        '<p style="font-size:0.9rem;color:#6a8290;margin-bottom:24px;line-height:1.6;text-align:center">Log in with your email to continue.</p>'+
        '<input id="chgLoginEmail" type="email" placeholder="you@example.com" style="width:100%;font-family:Jost,sans-serif;font-size:1rem;padding:14px 16px;border:1px solid #e0d8cc;background:#faf8f5;color:#162d38;outline:none;border-radius:10px;margin-bottom:16px">'+
        '<button id="chgLoginBtn" style="width:100%;padding:15px;font-family:Jost,sans-serif;font-size:0.95rem;font-weight:500;letter-spacing:0.04em;background:#1f4e60;color:#fff;border:none;cursor:pointer;border-radius:10px">Log In</button>'+
        '<p style="font-size:0.82rem;color:#6a8290;margin-top:16px;text-align:center">Don\'t have an account? <a id="chgToReg" href="#" style="color:#cc624c;font-weight:500">Sign Up</a></p>'+
      '</div>'+
      '<div id="chgDone" style="display:none;text-align:center;padding:24px 0">'+
        '<div style="font-size:3rem;margin-bottom:14px">&#127968;</div>'+
        '<h3 id="chgDoneTitle" style="font-family:Cormorant Garamond,Georgia,serif;font-size:1.5rem;color:#162d38;margin-bottom:8px">You\'re All Set!</h3>'+
        '<p id="chgDoneMsg" style="font-size:0.92rem;color:#6a8290">Happy house hunting!</p>'+
      '</div>'+
    '</div>';

    document.body.appendChild(ov);
    popup=ov;
    popupDismissed=true; try{sessionStorage.setItem('chg_popupDismissed','true')}catch(e){}
    partialData={};

    var confZone=document.getElementById('chgConfettiZone');
    var dots=document.querySelectorAll('.chgDot');

    function setDots(n){dots.forEach(function(d,i){d.style.background=i<n?'#cc624c':'#e0d8cc'})}
    function showS(n){
      ['chgS1','chgS2','chgS3','chgLogin','chgDone'].forEach(function(id){document.getElementById(id).style.display='none'});
      document.getElementById('chgDots').style.display=n>0?'flex':'none';
      if(n===1){document.getElementById('chgS1').style.display='';setDots(1)}
      else if(n===2){document.getElementById('chgS2').style.display='';setDots(2)}
      else if(n===3){document.getElementById('chgS3').style.display='';setDots(3)}
    }

    // Enter key triggers the current step's button
    ov.addEventListener('keydown',function(e){
      if(e.key==='Enter'&&e.target.tagName!=='A'){
        e.preventDefault();
        if(document.getElementById('chgS1').style.display!=='none') document.getElementById('chgN1').click();
        else if(document.getElementById('chgS2').style.display!=='none') document.getElementById('chgN2').click();
        else if(document.getElementById('chgS3').style.display!=='none') document.getElementById('chgSubmit').click();
        else if(document.getElementById('chgLogin').style.display!=='none') document.getElementById('chgLoginBtn').click();
      }
    });

    // Close
    document.getElementById('chgX').onclick=function(){popup.remove();popup=null};
    ov.onclick=function(e){if(e.target===ov){popup.remove();popup=null}};

    // Step 1 → 2
    document.getElementById('chgN1').onclick=function(){
      var name=document.getElementById('chgName').value.trim();
      if(!name){document.getElementById('chgName').style.borderColor='#cc624c';return}
      var p=name.split(/\s+/);
      partialData.firstName=p[0]||'';partialData.lastName=p.slice(1).join(' ')||'';
      spawnConfetti(confZone,15,false);
      showS(2);document.getElementById('chgEmail').focus();
    };

    // Saves the lead as soon as a usable email is entered, once per address
    function saveEmail(){
      var email=document.getElementById('chgEmail').value.trim();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return false;
      if(email===partialData.email)return true;
      partialData.email=email;
      partialData.source='Website Popup (partial - name+email)';
      partialData.events=window.chgTakeBrowsing();
      pushToCRM(partialData);
      partialData.events=[];
      ss('partialEmail',email);
      return true;
    }
    document.getElementById('chgEmail').addEventListener('blur',saveEmail);

    // Step 2 → 3
    document.getElementById('chgN2').onclick=function(){
      if(!saveEmail()){document.getElementById('chgEmail').style.borderColor='#cc624c';return}
      spawnConfetti(confZone,20,false);
      showS(3);document.getElementById('chgPhone').focus();
    };

    // Step 2 back
    document.getElementById('chgB2').onclick=function(){showS(1)};

    // Step 3 submit
    document.getElementById('chgSubmit').onclick=function(){
      partialData.phone=document.getElementById('chgPhone').value.trim();
      // Update the existing lead (created at step 2) with phone number
      pushToCRM({
        action:'update',
        email:partialData.email,
        phone:partialData.phone,
        source:'Website Registration Popup',
        smsConsent:window.chgSmsConsent('chgSmsPopup'),
        completeSignup:true
      });
      // Add browsing activity as a note on the lead's timeline
      var a=chgGetAnalytics();
      var viewedIds=(stats.viewedListings||[]).slice(-20).join(', ');
      if(stats.listingClicks>0){
        pushToCRM({
          action:'addNote',
          email:partialData.email,
          message:'Registration browsing activity: '+stats.listingClicks+' listings viewed | '+a.uniqueListings+' unique'+
            ' | Avg price: '+formatP(a.avgPrice)+' | Range: '+formatP(a.minPrice)+' - '+formatP(a.maxPrice)+
            ' | Top city: '+a.topCity+' | Pages: '+stats.pageViews+
            '\nRecent MLS IDs: '+viewedIds
        });
      }
      user={firstName:partialData.firstName,lastName:partialData.lastName,email:partialData.email,phone:partialData.phone,registeredAt:new Date().toISOString()};
      ss('user',user);ss('partialEmail','');
      renderAccountNav();
      spawnConfetti(confZone,40,true);
      document.getElementById('chgDots').style.display='none';
      ['chgS1','chgS2','chgS3','chgLogin'].forEach(function(id){document.getElementById(id).style.display='none'});
      document.getElementById('chgDone').style.display='';
      setTimeout(function(){if(popup){popup.remove();popup=null}},3000);
    };

    // Step 3 back
    document.getElementById('chgB3').onclick=function(){showS(2)};

    // Login
    document.getElementById('chgToLogin').onclick=function(e){e.preventDefault();
      ['chgS1','chgS2','chgS3','chgDone'].forEach(function(id){document.getElementById(id).style.display='none'});
      document.getElementById('chgDots').style.display='none';
      document.getElementById('chgLogin').style.display='';
    };
    document.getElementById('chgToReg').onclick=function(e){e.preventDefault();showS(1)};
    document.getElementById('chgLoginBtn').onclick=function(){
      var email=document.getElementById('chgLoginEmail').value.trim();
      if(!email){return}
      // Set user immediately so UI updates
      user={email:email,firstName:'',lastName:'',phone:'',registeredAt:new Date().toISOString()};
      ss('user',user);ss('partialEmail','');
      sendBrowsing(email);
      spawnConfetti(confZone,30,true);
      document.getElementById('chgLogin').style.display='none';
      document.getElementById('chgDoneTitle').textContent='Welcome Back!';
      document.getElementById('chgDoneMsg').textContent='Restoring your favorites...';
      document.getElementById('chgDone').style.display='';
      // Fetch lead data + restore favorites from the CRM
      restoreFavoritesFromCRM(function(){
        renderAccountNav();
        document.getElementById('chgDoneMsg').textContent=Object.keys(favorites).length>0
          ? Object.keys(favorites).length+' favorites restored!'
          : 'You\'re all set!';
        setTimeout(function(){if(popup){popup.remove();popup=null}},2000);
      });
    };
  }

  // The homepage contact form posts to Netlify Forms; copy it to the CRM on the way out
  document.addEventListener('submit',function(e){
    var form=e.target;
    if(!form||!form.getAttribute||form.getAttribute('name')!=='contact')return;
    var d=new FormData(form);
    var interest=d.get('interest')||'';
    var message=d.get('message')||'';
    pushToCRM({
      firstName:d.get('firstName'),
      lastName:d.get('lastName'),
      email:d.get('email'),
      phone:d.get('phone'),
      source:'Website Contact Form',
      smsConsent:window.chgSmsConsent('chgSmsForm'),
      note:'Contact form'+(interest?' ('+interest+')':'')+(message?'\n\n'+message:''),
      events:window.chgTakeBrowsing()
    });
  });

  // Auto-track listing clicks with price and city data
  document.addEventListener('click',function(e){
    var link=e.target.closest('a[href*="property.html"],.listing-card,.listing-prev-card,.result-card,.listing-popup,[onclick*="property.html"]');
    if(!link) return;

    var id='unknown', price=0, city='', mlsNumber='';

    // Try data attributes first (most reliable)
    if(link.dataset.price) price=parseFloat(link.dataset.price)||0;
    if(link.dataset.city) city=link.dataset.city;
    if(link.dataset.mlsid) id=link.dataset.mlsid;
    if(link.dataset.mlsnumber) mlsNumber=link.dataset.mlsnumber;

    // Also check parent card for data attrs
    if(!mlsNumber){
      var parentCard=link.closest('.listing-card,.listing-popup');
      if(parentCard&&parentCard.dataset.mlsnumber) mlsNumber=parentCard.dataset.mlsnumber;
    }

    // Extract MLS ID from href or onclick if not from data attr
    if(id==='unknown'){
      var href=link.getAttribute('href')||link.getAttribute('onclick')||'';
      var m=href.match(/id=(\d+)/);
      if(m) id=m[1];
    }

    // Extract price from card DOM if not from data attr
    if(!price){
      var card=link.closest('.listing-card,.listing-prev-card,.result-card,.listing-popup')||link;
      var priceEl=card.querySelector('[class*="price"]');
      if(priceEl){
        var pt=priceEl.textContent.replace(/[^0-9.KMkm]/g,'');
        if(pt.match(/[Mm]/))price=parseFloat(pt)*1000000;
        else if(pt.match(/[Kk]/))price=parseFloat(pt)*1000;
        else price=parseFloat(pt)||0;
      }
    }

    // Extract city from card DOM if not from data attr
    if(!city){
      var card2=link.closest('.listing-card,.listing-prev-card,.result-card,.listing-popup')||link;
      var addrEl=card2.querySelector('[class*="address"],[class*="addr"]');
      if(addrEl){
        var parts=addrEl.textContent.split(',');
        if(parts.length>=2) city=parts[parts.length-1].trim();
      }
    }

    console.log('[CHG] Track click: id='+id+' mlsNumber='+mlsNumber+' price='+price+' city='+city);
    window.chgTrackListingClick(id,price,city,mlsNumber);
  });

  checkThreshold();
})();
