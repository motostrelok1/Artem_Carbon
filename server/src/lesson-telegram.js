// Treat a private paid-lesson Telegram invite as a secret server setting.
// Never commit the real invite to the public repository or expose it on the site.
export function validateTelegramLessonInviteUrl(value){
 if(typeof value!=='string'||!value.trim())throw Error('Telegram lesson invite is not configured');
 let url;
 try{url=new URL(value.trim())}catch{throw Error('Invalid Telegram lesson invite URL')}
 if(url.protocol!=='https:'||url.hostname!=='t.me'||url.port||
    url.username||url.password||url.search||url.hash||
    !/^\/\+[A-Za-z0-9_-]{12,}$/.test(url.pathname))
  throw Error('Invalid Telegram lesson invite URL');
 return url.href;
}
