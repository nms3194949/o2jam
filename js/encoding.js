"use strict";
/* ============================================================
   OJN_OJM_PARSER_START — pure parsers (no DOM), format per the
   public Open2Jam / CXO2 documentation. Original implementation.
   ============================================================ */
const TITLE_ENCODINGS = ["auto","big5","gbk","euc-kr","shift_jis"];
const COMMON_HAN = new Set(
  "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞" +
  "們這中為國要時來們生到作地於出就分對成會可主發年動同工也能下過子說產種面而方後多定行學法所民得經十三之進著等部度家電力裡如水化高自二理起小物現實加量都兩體制機當使點從業本去把性好應開它合還因由其些然前外天政四日那社義事平形相全表間樣與關各重新線內數正心反你明看原又麼利比或但質氣第向道命此變條只沒結解問意建月公無系軍很情者最立代想已通並提直題黨程展五果料象員革位入常文總次品式活設及管特件長求老頭基資邊流路級少圖山統接知較將組見計別她手角期根論運農指幾九區強放決西被幹做必戰先回則任取據處隊南給色光門即保治北造百規熱領七海口東導器壓志世金增爭濟階油思術極交受聯什認六共權收證改清己美再採轉更單風切打白教速花帶安場身車例真務具萬每目至達走積示議聲報鬥完類八離華名確才科張信馬節話米整空元況今集溫傳土許步群廣石記需段研界拉林律叫且究觀越織裝影算低持音眾書佈復容兒須際商非驗連斷深難近礦千周委素技備半辦青省列習響約支般史感勞便團往酸歷市克何除消構府稱太準精值號率族維劃選標寫存候毛親快效斯院查江型眼王按格養易置派層片始卻專狀育廠京識適屬圓包火住調滿縣局照參紅細引聽該鐵價嚴龍飛" +
  "愛爱情歌心夢梦想夜月星風风雨雪花春夏秋冬山海河江湖城市路人生世界時間时间朋友兄弟姐妹父母孩子男女王后公主天使惡魔恶魔戰爭战争和平自由快樂快乐悲傷悲伤眼淚泪微笑回憶回忆未來未来過去过去現在现在永遠永远瞬間瞬间命運命运緣分缘分相遇離別离别等待守候承諾承诺誓言秘密謊言谎言真心假意溫柔温柔堅強坚强勇敢幸福痛苦寂寞孤單孤单思念想念忘記忘记記得记得相信希望絕望绝望光明黑暗黎明黃昏黄昏清晨午夜凌晨夕陽夕阳彩虹天空大地海洋島嶼岛屿森林草原沙漠雪山雲朵云朵雷電雷电火焰冰雪玫瑰百合櫻花樱花桃花梅花蘭花兰花菊花蓮花莲花弦琴鼓舞唱跳聽听看見见聞闻說说話话讀读寫写畫画詩诗詞词曲調调節节奏響响聲声響响亮靜静鬧闹熱热冷暖涼凉甜苦酸辣香臭美醜丑善惡恶真假對对錯错新舊旧老少大小多少高低長长短遠远近快慢輕轻重強强弱硬軟软明暗清濁浊深淺浅厚薄寬宽窄胖瘦圓圆方直彎弯" +
  "王李張刘陳杨黃周吴徐孫胡朱高林何郭馬羅梁宋鄭謝韓唐馮于董蕭程曹袁鄧許傅沈曾彭呂蘇盧蔣蔡賈丁魏薛葉閻余潘杜戴夏鍾汪田任姜范方石姚譚廖鄒熊金陸郝孔白崔康毛邱秦江史顧侯邵孟龍萬段雷錢湯尹黎易常武莫賀賴龔文劉陳楊黃吳孫馬羅鄭謝韓馮蕭鄧許呂蘇盧蔣賈葉閻餘潘鍾譚鄒陸郝顧龍萬錢湯賀賴龔張刘陈杨黄吴孙马罗郑谢韩冯萧邓许吕苏卢蒋贾叶阎余潘钟谭邹陆郝顾龙万钱汤贺赖龚" +
  "偉芳娜秀英敏靜麗強磊軍洋艷勇傑娟濤明超雪霞平剛桂華玉萍紅玲芬燕偉芳娜秀英敏静丽强磊军洋艳勇杰娟涛明超雪霞平刚桂华玉萍红玲芬燕杰倫伦俊傑杰依林奕迅學学友德華华富城黎明力宏陶喆羅罗志祥蕭萧亞亚軒轩梁靜静茹燕姿五月天蘇苏打綠绿馥甄鄧邓紫棋薛之謙谦榮荣浩毛不易晨宇張张杰宥嘉丞琳心凌佳瑩莹文蔚那英韓韩紅红汪峰朴樹树許许巍鄭郑鈞钧謝谢霆鋒锋小春瑋玮柏弦子" +
  "威堂初体熱情刺激回雪月花姫王子様物語声楽作詞編歌手恋涙笑顔運命縁出会別待守約束嘘真実優勇寂孤覚絶望闇黎黄昏朝夕陽虹島森草砂漠雲雷炎氷桜桃梅蘭菊蓮鼓跳聴聞話読書画詩詞調節響静騒暖涼甘辛香臭醜偽正誤若速遅軽硬軟濁浅厚広狭丸角直曲転旋律奏演舞台劇場映画写真絵本語学学校先生生徒友達家族両親兄弟姉妹子供大人男女子供老人若者青年少女少年" +
  "服韩馬马荣誉木星国台钢琴鋼版魅惑雕刻蝴蝶舞曲" +
  "旋转吧动漫游戏电竞网络手机电脑软件数据信息系统平台用户账号密码登录注册下载上传分享评论点赞关注粉丝直播视频音频图片文件动画特效闪烁发光阴影边框圆形三角星形心形花形叶形云形雨形雪形火形水形山形海形光形影形梦形幻形灵形魂形神形仙形魔形妖形怪形兽形鸟形鱼形虫形蝶形蜂形蛇形龙形虎形狮形狼形狐形兔形猫形狗形马形羊形牛形猪形鸡形鸭形鹅形鸽形鹰形鸦形雀形燕形鹤形凤形凰形麒麟龟形蟹形虾形贝形螺形");
const COMMON_HANGUL = new Set(
  "은는이가을를에의와과도으로에서한하다있다없다되다보다주다받다알다모르같크작많적좋싫새롭어렵쉽빠르느리" +
  "사랑해요감사합니다안녕하세한국서울사람친구가족학교선생학생음악노래영화책시간오늘내일어제지금여기저기어디무엇왜어떻게얼마정말진짜너무아주조금많이빨리천천히행복슬픔기쁨눈물미소마음세상하늘바다바람비눈꽃봄여름가을겨울밤낮아침저녁꿈별달빛어둠기억추억약속비밀거짓진심운명인연만남이별기다림영원순간미래과거현재자유평화전쟁천사악마왕여공주소년녀남자아이어른엄아빠형누나오빠언니동생" +
  "김이박최정강조윤장임한오서신권황안송홍전고문양손배백허유남심노하곽성차주우구민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용준연도예시우하원호후건선정승현민혁훈유수이윤규태동성영철희미경숙순자옥명" +
  "년월일시분초개명원번차회곳때것들수중대소신구전후내외상하좌우동서남북춘추동하청백적흑황녹청자분홍" +
  /* frequent syllables of Korean song titles / artist names */
  "각간갈감갑강개건걸검것게겠겨격견결경계곡곤골공과관광교국군굴권귀규그극근글금급긴길까깨꺼께꼬꽃꾸꿈끄끝낙난날남낭내냐너널넘네녀녁념녕녹논놀농높누눈뉴느늘능니닌님단달담답당댄더덕던덤데독돌동되된될두둘뒤드득든들듬등디딩따때떠또뚜뜨라락란람랑래랜러럭런럼레려력련렬령례로록론롤롭료루류륙르른를름리린림립링막만많말맘맛망매맨머먹먼멀메며면명목몰몸못무묵문물뭐미민밀밑바박반받발밤방배백버번벌범법벗베벤별병보복본볼봄봉부북분불붉브비빈빌빛빠뻐뽀뿌사삭산살삶삼상새색생서석선설섬성세센셀소속손솔송수숙순술숨쉬스슨슬습승시식실심십싱싸쓰씨악안않알암압앗앙애액야약양어억언얼엄업없에엔엘여역연열염영예오옥온올옷와완왕외요욕용우운울움웃원월위유육윤으을음응의익인일임입있잉작잔잘잠장재잼저적전절점접정제조족존졸종좋좌죄주죽준줄중즈즉즐직진질짐집징짜째쪽찌착찬찰참창채책처척천철첫청체쳐초촌총최축춘출춤충취츠층치친칠침카칸캐커컴케켜코콘콜쿠크큰클키킨킹타탁탄탈탐탑태택터턴테텔토톤통투트특티팀파판팔패퍼페펜편평포폭표푸풀품퓨프플피필핑학한할함합항해핵했행향허헌험헤혀혁현혈협형혜호혹혼홀홍화확환활황회획효후훈휘휴흐흑흔흘흥희흰히힘");
const isHangulCh = c => c >= 0xAC00 && c <= 0xD7A3;
const isHanCh = c => (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xF900 && c <= 0xFAFF);
function scoreDecodedText(s, enc){
  let score = (enc === "big5" || enc === "gbk") ? 1 : 0;
  /* hanja glued to hangul (허据, 삶价) is the fingerprint of Chinese bytes
     read as EUC-KR; a pure hanja run (東方蒼天歌) is legitimate */
  if (enc === "euc-kr"){
    const cps = [...s].map(ch => ch.codePointAt(0));
    for (let i = 1; i < cps.length; i++)
      if ((isHanCh(cps[i]) && isHangulCh(cps[i - 1])) || (isHangulCh(cps[i]) && isHanCh(cps[i - 1]))) score -= 10;
  }
  for (const ch of s){
    const c = ch.codePointAt(0);
    if (c === 0xFFFD) score -= 40;
    else if (c >= 0xE000 && c <= 0xF8FF) score -= 35;
    else if (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) score -= 25;
    else if (c < 0x7F) score += 0.1;
    else if ((c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) ||
             (c >= 0xF900 && c <= 0xFAFF)){
      score += COMMON_HAN.has(ch) ? 10 : -2.5;
      if (c >= 0x3400 && c <= 0x4DBF) score -= 6;
      if (c >= 0xF900) score -= 5;
      if (enc === "euc-kr") score -= 6;
    }
    else if (c >= 0xAC00 && c <= 0xD7A3){
      score += COMMON_HANGUL.has(ch) ? 7 : -3;
      if (enc !== "euc-kr" && enc !== "utf-8") score -= 9;
    }
    else if (c >= 0x3040 && c <= 0x30FF)
      score += (enc === "shift_jis" || enc === "utf-8") ? 10
             : (enc === "gbk" || enc === "euc-kr") ? 5 : -9;
    else if (c >= 0xFF61 && c <= 0xFF9F) score -= 7;
    else if (c >= 0x3130 && c <= 0x318F) score -= 7;
    else if (c >= 0xFF00 && c <= 0xFF60) score += 1;
    /* CJK punctuation / iteration mark (々【】「」、。・): a strong
       sign of a correct Japanese/Chinese decode, not mojibake */
    else if (c >= 0x3000 && c <= 0x303F) score += 4;
    /* decorative symbols common at title heads (♪ ★ ☆ ♥ ◆ ● ▲):
       rewarding them stops a wrong-encoding decode that turns the
       symbol into a rare hanzi from winning on points */
    else if ((c >= 0x2160 && c <= 0x217F) || (c >= 0x2460 && c <= 0x24FF)) score += 4;
    else if (c >= 0x2500 && c <= 0x25FF) score += 2;
    else if (c >= 0x2600 && c <= 0x27BF) score += 4;
    else if (c >= 0x2500 && c <= 0x2BFF) score -= 8;
    else if (c >= 0x0370 && c <= 0x04FF) score -= 5;
    else if (c >= 0x2000 && c <= 0x206F) score += 0.5;
    else score -= 3;
  }
  return score;
}
function trimNulBytes(bytes){
  let end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  return bytes.slice(0, end);
}
function tryDecodeBytes(bytes, enc, fatal){
  try{ return new TextDecoder(enc, { fatal: !!fatal }).decode(bytes); }
  catch(e){ return null; }
}
/* Decode title/artist/noter as one group: all fields share one encoding,
   chosen by merged common-character score. Raw bytes are kept by callers
   so a manual encoding switch can re-decode without reloading files. */
function decodeTextGroup(fields, forced){
  const keys = Object.keys(fields), out = {}, raw = {};
  keys.forEach(k => { raw[k] = trimNulBytes(fields[k] || new Uint8Array()); });
  if (forced && forced !== "auto" && TITLE_ENCODINGS.includes(forced)){
    keys.forEach(k => { out[k] = (tryDecodeBytes(raw[k], forced, false) || "").trim(); });
    out.encoding = forced;
    return out;
  }
  if (!keys.some(k => raw[k].some(b => b > 0x7E))){
    keys.forEach(k => { out[k] = new TextDecoder("ascii").decode(raw[k]).trim(); });
    out.encoding = "ascii";
    return out;
  }
  for (const fatal of [true, false]){
    let best = null;
    for (const enc of ["utf-8","big5","gbk","euc-kr","shift_jis"]){
      let score = enc === "utf-8" ? 12 : 0, ok = true;
      const vals = {};
      for (const k of keys){
        const s = tryDecodeBytes(raw[k], enc, fatal);
        if (s === null){ ok = false; break; }
        vals[k] = s.trim();
        score += scoreDecodedText(s, enc);
      }
      if (ok && (!best || score > best.score)) best = { score, vals, enc };
    }
    if (best){
      /* some packs mix encodings inside one file (a GBK title with an
         EUC-KR or Big5 artist): when decoding each field on its own
         scores clearly better than the shared choice, use that */
      if (keys.length > 1){
        let sum = 0; const per = {}, encs = new Set();
        for (const k of keys){
          if (!raw[k].some(b => b > 0x7E)){ per[k] = new TextDecoder("ascii").decode(raw[k]).trim(); sum += raw[k].length * 0.1; continue; }
          const f = decodeTextGroup({ [k]: raw[k] });
          per[k] = f[k]; encs.add(f.encoding);
          sum += scoreDecodedText(f[k], f.encoding) + (f.encoding === "utf-8" ? 12 : 0);
        }
        if (encs.size > 1 && sum - best.score >= 12){
          Object.assign(out, per); out.encoding = "mixed"; return out;
        }
      }
      Object.assign(out, best.vals); out.encoding = best.enc; return out;
    }
  }
  keys.forEach(k => { out[k] = ""; });
  out.encoding = "utf-8";
  return out;
}
function decodeLegacyString(bytes, forced){
  return decodeTextGroup({ value: bytes }, forced).value;
}
