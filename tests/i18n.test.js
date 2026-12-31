import {test} from 'node:test';
import assert from 'node:assert/strict';
import {translate,detectLanguage,deviceType,missingTranslations} from '../i18n.js';
test('DE, EN, RU dictionaries cover identical keys; browser locale and saved choice are honored',()=>{
  assert.deepEqual(missingTranslations(),[]);
  assert.equal(detectLanguage(null,'ru-RU'),'ru');assert.equal(detectLanguage(null,'de-DE'),'de');assert.equal(detectLanguage(null,'fr-FR'),'en');
  assert.equal(detectLanguage({getItem:()=> 'en'},'ru-RU'),'en');
  assert.equal(translate('ru','sendMove'),'Отправить ход');assert.equal(translate('en','moveReady',{from:'e2',to:'e4'}),'e2 → e4 · Move ready');
});
test('installation device detection distinguishes iPhone, desktop-mode iPad, Android and desktop',()=>{
  assert.equal(deviceType({userAgent:'Mozilla iPhone',platform:'iPhone'}),'ios');
  assert.equal(deviceType({userAgent:'Mozilla Macintosh',platform:'MacIntel',maxTouchPoints:5}),'ios');
  assert.equal(deviceType({userAgent:'Mozilla Android',platform:'Linux'}),'android');
  assert.equal(deviceType({userAgent:'Mozilla Windows',platform:'Win32'}),'desktop');
});
test('Hodvi branding is localized without changing the English game name',()=>{
  for(const lang of ['de','en','ru']){
    for(const key of ['appTitle','shareTitle','shareGame','installedHint','iosHint','androidHint','desktopHint','turnUnsupported'])assert.match(translate(lang,key),/Hodvi/);
  }
  assert.equal(translate('en','chessVariant'),'Chess');
});
