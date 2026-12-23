/* niderlabs.com — langue, en-tête, apparition. Aucun appel réseau. */
(function(){
  var html=document.documentElement;
  var LANGS=(html.getAttribute('data-langs')||'en fr').split(' ');
  function store(k,v){try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v)}catch(e){return null}}
  function pick(l){return LANGS.indexOf(l)>=0?l:(LANGS.indexOf('en')>=0?'en':LANGS[0])}
  function setLang(l,save){
    var want=l;l=pick(l);html.lang=l;if(save)store('nl-lang',want);
    document.querySelectorAll('.lang button').forEach(function(b){b.hidden=LANGS.indexOf(b.dataset.lang)<0;b.setAttribute('aria-pressed',b.dataset.lang===l)});
  }
  var nav=((navigator.languages&&navigator.languages[0])||navigator.language||'en').slice(0,2).toLowerCase();
  setLang(store('nl-lang')||nav,false);
  document.querySelectorAll('.lang button').forEach(function(b){b.addEventListener('click',function(e){e.stopPropagation();var l=b.dataset.lang;if(l===html.lang){var o=LANGS.filter(function(x){return x!==l});if(o.length)l=o[0]}setLang(l,true)})});
  document.querySelectorAll('.lang').forEach(function(g){g.addEventListener('click',function(){var o=LANGS.filter(function(x){return x!==html.lang});if(o.length)setLang(o[0],true)})});

  var head=document.querySelector('header');
  if(head){
    window.addEventListener('scroll',function(){head.classList.toggle('scrolled',window.scrollY>8)},{passive:true});
    var mb=head.querySelector('.menu-btn');
    if(mb)mb.addEventListener('click',function(){var o=head.classList.toggle('open');mb.setAttribute('aria-expanded',o)});
    head.querySelectorAll('nav a').forEach(function(a){a.addEventListener('click',function(){head.classList.remove('open');if(mb)mb.setAttribute('aria-expanded','false')})});
  }
  var reduce=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var IO='IntersectionObserver' in window;
  var rv=[].slice.call(document.querySelectorAll('.reveal'));
  if(rv.length){
    if(IO&&!reduce){
      var ro=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');ro.unobserve(e.target)}})},{threshold:.1});
      rv.forEach(function(r){ro.observe(r)});
    }else rv.forEach(function(r){r.classList.add('in')});
  }
})();

/* Adresses e-mail protégées : reconstituées ici, jamais écrites en clair dans les pages. */
(function () {
  function mel() {
    var e = document.querySelectorAll(".mel[data-u]"), i, a, m, s;
    for (i = 0; i < e.length; i++) {
      a = e[i]; m = a.getAttribute("data-u") + "@" + a.getAttribute("data-d");
      if (a.tagName === "A") { s = a.getAttribute("data-s"); a.setAttribute("href", "mailto:" + m + (s ? "?subject=" + s : "")); }
      if (a.hasAttribute("data-voir")) a.textContent = m;
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mel); else mel();
})();
