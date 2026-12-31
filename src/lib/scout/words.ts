// Words that say what kind of event it is, in the languages the scout meets.
//
// Not the last word on anything: the model starts from these and learns how far each
// can be trusted. They matter most for word parts, "Feuerwehr|fest", and for the
// labels that towns print next to their events, "Kategorie: Konzert".

import { fold } from './dates';

export const TOPICS = ['music', 'sports', 'art', 'food', 'community', 'fitness', 'outdoors'] as const;
export type Topic = typeof TOPICS[number];

export const TOPIC_WORDS: Record<Topic, string> = {
  music: `konzert neujahrskonzert concert concerto concierto koncert konsert konsertti hangverseny koncertas koncerts kontsert band live livemusik
   musik music musica musique hudba hudebni muzyka zene musiikki orchester orchestra orchestre orquesta orkest orkiestra orchestr zenekar
   blaskapelle musikverein musikkapelle feldmusik fanfare harmonie filharmonie philharmonie sinfonie symphonie chor choir coro chorale coral
   kor sbor zbor korus chorkonzert jazz rock blues gospel techno disco diskoteka dj party karaoke singen gesang song songs lied lieder pisne
   kolinda opera oper operette opereta gala festival openair clubbing tanz tanzabend tanznachmittag dance danse baile ballo tanec tanecni
   zabava tancovacka ball bal ples plesy bál tancestély zabawa taniec fado flamenco recital orgel organ orgue varhany akustik acoustic
   unplugged tribute quartett trio duo ensemble brass guitar piano klavier tanssit dansband kapela dechovka cimbalova
   musikanten musikkapelle musikverein blasmusik volksmusik schlagerparty schlager liederabend liedertafel gesangverein saenger tenoere tenor sopran soprano
   swing soul funk punk metal folk country hiphop techno orgelkonzert kammermusik kammerorchester bigband jam session openmic singalong koor zang zanger optreden muziek
   muzikanten harmonieorkest fanfares chanson chansons chanteur chants musicale musicali cantante cantautore banda bandas musicas canto cantos cante guitarra
   piosenki piosenka koledy kolędowanie koncertowy muzyczny muzyczna pisnicky zpivani spievanie hudobny hudobna hudebniho muziky enekkar korustalalkozo zenes
   nepdal koncerti pjesme glazba glazbeni glasba glasbeni concertul muzica cantece colinde dziesmas dainos muusika laulu laulajaiset yhteislaulu iskelma
   bandet spelar visor allsang julkonsert nyarskonsert sing trommeln drum drums percussion alphorn jodler jodlerabend tanzen tanzkurs linedance salsa tango walzer milonga
   valcik thedansant dansavond dansmiddag soireedansante guinguette ballo liscio valssit tanssi`,
  sports: `sport sports sportovni sportowe deporte deportes esporte turnier tournament torneo tournoi turnaj turniej torna turnering turnaus match spiel zapas mecz merkozes partita partido fussball football
   futbol calcio futebol soccer fotbal nohejbal basketball volleyball volejbal handball tennis stolni tenis tischtennis ping pong pickleball
   eishockey hokej hockey rugby baseball lauf silvesterlauf volkslauf marathon halbmarathon run race rennen corsa carrera corrida course beh
   behy bieg futas juoksu lopp skirennen slalom cup pokal pohar puchar kupa copa coppa meisterschaft championship campionato campeonato
   mistrovstvi mistrzostwa radrennen cyklo triathlon biathlon schwimmen swim skate skating eislaufen schlittschuh brusleni korculovanie
   patinaje patinoire pattinaggio schaatsen stocksport eisstock kegeln bowling schach chess sachovy ajedrez echecs golf turnen karate judo dart
   sipky petanque boule schiessen schuetzen gym badminton rodeo wrestling boxen skikurs ski skifahren
   sportfest sportovy sportovni eisstockschiessen eisstockturnier hallenturnier hallenmasters hallenfussball futsal floorball florbal unihockey innebandy koszykowka siatkowka
   pilka nozna kosarkaska kosarka nogomet rukomet odbojka jalkapallo jaakiekko fotboll fodbold handboll bandy basket baloncesto balonmano voleibol pallavolo pallacanestro
   ciclismo ciclistica cyclisme velo cyclocross mtb mountainbike duathlon crosslauf skitag langlauf langlaufrennen riesentorlauf abfahrt skispringen schlittenrennen
   hornschlittenrennen rodelrennen regatta segeln rudern kanu reitturnier reiten pferderennen hipica equitazione tir tiro archery bogenschiessen boccia bocce bouledrome billard
   billiard snooker darts darttoernooi wedstrijd toernooi voetbal hardloop loop wielrennen koers schaken schaak zavod zavody sutaz sutaze preteky turnir turnirji tekma
   utakmica prvenstvo verseny futoverseny bajnoksag kupa concurs campionat meci cursa trail trailrunning jogging fun parkrun sprint athletics leichtathletik
   playoff playoffs league liga ligaspiel heimspiel auswaertsspiel derby vs tenniscamp fussballcamp skischule aquathlon freibadfest schwimmkurs`,
  art: `ausstellung vernissage finissage exhibition exhibit mostra exposition exposicion exposicao exposicio tentoonstelling wystawa vystava vystavy
   kiallitas nayttely utstallning izlozba razstava theater theatre teatro divadlo teatr szinhaz teatteri teater kazaliste gledalisce
   predstaveni predstava spektakl kabarett cabaret kabaret comedy comedian komedie komoedie standup lesung reading lettura lectura cteni
   autorska buch libro kniha konyv film kino cinema cine movie movies kinderkino filmabend museum museo musee muzeum museu galerie gallery
   galleria kunst art arte culture kultur puppentheater kasperl kasperltheater loutky pohadka marionetten figurentheater musical ballett ballet
   cirque circus zirkus buchpraesentation vortrag lecture conferenza conference conferencia prednaska beseda besedy wyklad eloadas foredrag
   spectacle schauspiel premiere fuehrung stadtfuehrung kuratorenfuehrung visita guidata guided tour prohlidka rundgang bilderbuchkino
   literatur poetry storytelling multimedia
   kinoabend filmvorfuehrung filmmatinee film films filmy filma filmas seans projection proiezione projekcia projekcija proyeccion vetites elokuva elokuvat bio biograf
   theaterstueck theaterabend theaterauffuehrung laientheater volkstheater krimi krimidinner komoedien lustspiel kleinkunst kabarettist satire impro improtheater
   improvisation humorist humour comico comicos comicita monologo monologos monologue teatrale teatral teatralny toneel toneelstuk voorstelling cabaretier humo
   vaudeville farce piece spettacolo spettacoli spettacol piesa espectaculo espetaculo obra comedia commedia dramat komedia przedstawienie spektakel komedija komedie
   szindarab eloadas naytelma teaterforestilling forestilling forestallning utstilling utstalling udstilling naytos izstade paroda naitus expo expozice expozicia expozitie izlozbe
   razstave fotoausstellung kunstausstellung sonderausstellung fotografie photography foto malerei painting malen aquarell zeichnen skulptur sculpture keramik
   ceramica autorenlesung buchvorstellung literaturabend literatuur lezing voordracht boekvoorstelling buecherflohmarkt presentazione libri livre livres lecteurs auteur autorin
   autor autora escritor clube leitura bookclub lukupiiri lasecirkel literarni literarny literacki spotkanieautorskie knihy kniznica povest pohadky pohadkove rozpravka conte
   contes conteur cuentacuentos cuento marchen maerchen maerchenstunde vorlesestunde puppenspiel marionette burattini titeres babszinhaz reisevortrag lichtbildervortrag
   diavortrag fotovortrag prelekcja preskusanje prednaska predavanje luento foredraget istorie historie historia storia geschichte history archaeologie zauberer zaubershow magic
   magie magician mentalist variete artisten eisrevue burgfuehrung schlossfuehrung kirchenfuehrung museumsfuehrung nachtfuehrung themenfuehrung visites guidee guidees rondleiding
   komentovana zwiedzanie tarlatvezetes opastus`,
  food: `weinfest wein wine vino vin vina vinum borfesztival heuriger heurigen markt market mercato mercatino marche mercado mercadillo trh trhy
   jarmark jarmarok vasar tori marknad sejem bauernmarkt farmers wochenmarkt flohmarkt troedelmarkt brocante vide grenier rommelmarkt burza
   blesi christkindlmarkt weihnachtsmarkt adventmarkt genuss kulinarik food essen fruehstueck brunch breakfast lunch dinner mittagstisch
   mittagessen repas souper diner cena pranzo sagra degustation degustace degustazione tasting bier beer pivo bierfest grillfest punsch
   punschstand gluehwein kirtag kirchtag oktoberfest kochkurs fischessen zabijacka hody kost slivovice raclette fondue buffet pancake barbecue
   gastronomie menue
   weinverkostung verkostung weinprobe bierprobe weinwanderung buschenschank frueschoppen fruehschoppen weisswurst weisswurstfruehstueck wuerstel bratwurst grillen
   grillabend grillade spanferkel schnitzel schnitzelessen gansl ganslessen wildwochen spargel spargelessen heringsschmaus schlachtfest schlachtplatte sautanz backhendl fischraeuchern
   knoedel suppe suppenessen suppensonntag kuchen kuchenbuffet kaffeeklatsch backen baeckerei kochen kochabend cooking bake bakery tapas paella barbacoa gastronomica gastronomico
   gastronomia gastronomique cena cenone aperitivo aperitif aperitivi polenta polentata castagnata porchetta pizza pasta spaghetti burger foodtruck foodtrucks streetfood
   cocktail cocktails cocktailbar happyhour winery brewery beerfest bierfestival whisky gin rum winetasting apero raclettes choucroute moules frites huitres crepes galette
   gluehweinstand punschhuette punschhuettn gluehmost weihnachtsmaerkte wintermarkt ostermarkt krammarkt jahrmarkt herbstmarkt fruehlingsmarkt handwerksmarkt kunsthandwerksmarkt
   regionalmarkt schmankerl schmankerlmarkt kerstmarkt kerstmarkten jaarmarkt boerenmarkt vlooienmarkt braderie eetfestijn eetfestijnen mosselfestijn spaghettiavond ontbijt
   julemarked julmarknad loppis loppmarknad loppemarked joulumarkkinat markkinat kirpputori kirppis targ targi targowisko kiermasz kermasz degustacja wino vinobrani vinobranie
   gulas gulasfozo kolbasz disznovagas disznotor bor boraszat pite piac adventivasar karacsonyivasar sajam vinski vinar martinovanje degustacija koline trziste
   festinvin targul bazar bazaar bourse puces mercadinho feira feirinha mercat fira castanyada calcotada tirgus tirdzins turgus laat`,
  community: `fest dorffest stadtfest feuerwehrfest pfarrfest sommerfest kirchweih kermesse fete fiesta fiestas festa festas festes slavnost slavnosti
   oslava oslavy unnep juhla fasching faschingsumzug fasnacht fastnacht karneval carnival carnevale carnaval masopust fasiangy maskenball
   maskarni maskarny farsang laskiainen krampus perchten rauhnacht nikolo mikulas sinterklaas befana magi reyes reis dreikoenig dreikoenigs
   sternsinger trikralova trikralovy maibaum majka majky sonnwend osterfeuer umzug parade pruvod kinderfest kinder children kids family
   familien deti detsky enfants bambini ninos gyerek lapset senioren senioru seniorennachmittag treffen treff meetup setkani stretnutie
   spotkanie talalkozo charity benefiz storytime storywalk craft basteln tvorive dilna dilny workshop kurs course atelier taller laboratorio
   spielenachmittag spieleabend spelen jeux giochi neujahrsempfang neujahrsapero apero receptie nieuwjaarsreceptie voeux frauen verein bingo
   loto tombola quiz kviz silvester silvesterparty silvestr silvestrovska sylwester sylwestrowy szilveszter capodanno nochevieja reveillon
   nyttar oudejaarsavond newyear feuerwerk fireworks ohnostroj ognisko tuzijatek messe gottesdienst andacht bohosluzby mise messa misa missa
   mass mis kostel worship weihnachten vanocni vianocny noel natale navidad natal christmas advent krippe presepe betlem jaslice ostern easter
   velikonocni valentine repair cafe stammtisch elternkind baby bibliothek library knihovna
   dorfabend dorffeste stadtfeste volksfest schuetzenfest heimatfest jubilaeum jubilaeumsfeier jubilee anniversary anniversaire aniversario anniversario vyroci vyrocie
   rocnica faschingsball faschingssitzung prunksitzung kappensitzung gschnas narrensprung narrentreffen rosenmontag weiberfastnacht rosenmontagszug kinderfasching kindermaskenball
   guggen bal masque maskers karnevalov karnevalist fastelavn fastelovend karnawal karnawalowy bursztyn pust pustovanje maskare masky poklad
   krampuslauf perchtenlauf nikolausfeier nikolaus nikolausmarkt adventfeier adventsfeier adventsingen adventkranz weihnachtsfeier weihnachtssingen weihnachtsbaum kerst kerstfeest
   kersthappening sint intocht jul julgran juletraefest juletrefest joulu jouluinen karacsony karacsonyi luciatag lucia bozic bozicni craciun ziemassvetki jauna gada kaledos
   kaledu koleda kolednici cabalgata cabalgatas pregon belen belenes zambomba procesion procession processione processo romeria romerias patronales verbena verbenas hogueras
   hoguera reyesmagos campanadas uvas cotillon virada passagem ano reis silvesterfeier silvestergala silvesterball neujahr neujahrstreffen neujahrsfeier newyears nye
   countdown nieuwjaarsborrel nieuwjaarsduik kerstboomverbranding nyarsafton uusivuosi vuodenvaihde ujev ujevi szilveszteri novoletni novogodisnji docek revelion capdany
   seniorennachmittag seniorentreff seniorenkaffee seniorencafe seniorenkreis seniorenfasching seniorenfeier seniorenbund pensionisten pensionistenverband rentner rentnertreff
   seniors seniorzy seniorow seniorov dochodcov duchodcu anziani mayores nyugdijas elakelaiset frauenkreis frauentreff frauenfruehstueck maennertreff muettertreff
   mutterkind eltern krabbelgruppe spielgruppe spielkreis babytreff kinderprogramm kinderfeest kinderbasteln ferienprogramm ferienspass jugendtreff jugend jugendliche youth teens
   strickrunde stricktreff stricken haekeln naehen naehkurs knitting crochet crafts quilting handarbeit handarbeiten handarbeitsrunde haken breien tricot couture basteltag
   bastelnachmittag kreativ kreativnachmittag kreativni rucne manualita manualidades artesania warsztaty warsztat radionica delavnica foglalkozas kezmuves pajama tyopaja
   verkstad pyssel basteltreff spieletreff spielecafe kartenspiel jassen preisjassen schnapsen preisschnapsen skat skatturnier preisskat watten tarock belote tarot concours
   boardgames gamesnight lego trivia pubquiz erzaehlcafe trauercafe begegnungscafe cafetreff kaffeenachmittag koffie koffiemoment buurt buurtfeest inwoners bewoners ontmoeting
   ontmoetingen rencontre rencontres incontro encuentro encontro convivio samvaer sammenkomst traff tapaaminen susret druzenje srecanje intalnire tikšanas susitikimas
   blutspende blutspenden blooddrive blood donation donacion sang krvi krve darovani darovanie flurreinigung saubermachen cleanup putzaktion ramadama aufraeumaktion sternsingen
   sternsingeraktion dreikoenigssingen glockenlaeuten friedenslicht friedensgebet gebet gebetskreis bibelkreis bibelstunde rosenkranz erstkommunion firmung konfirmation taufe christmette
   metten krippenspiel krippenfeier krippenausstellung weltgebetstag oecumenisch gudstjeneste gudstjanst jumalanpalvelus istentisztelet eucaristia culte celebration
   veglia veillee vigil commemorazione commemoration commemoracion ceremonie ceremony ceremonia cerimonia gedenkfeier gedenken memorial tagderoffenentuer openhouse portes ouvertes
   puertas abiertas porteaperte generalversammlung jahreshauptversammlung buergerversammlung reparatur repaircafe talk austausch`,
  fitness: `yoga joga pilates zumba fitness gymnastik turnkurs workout training trening cviceni cvicenie edzes meditation meditace qigong taichi tai chi
   stretching rueckenfit aerobic wellness entspannung rueckengymnastik seniorengymnastik ginnastica gymnastique gimnasia kondice bewegung
   breathwork
   rueckengymnastik wirbelsaeulengymnastik wassergymnastik aquagymnastik aquafit aquagym aquafitness gymnastics gym gymnastiek gympa jumppa kuntosali turnen turnstunde damenturnen
   maennerturnen kinderturnen elternkindturnen sitzgymnastik stuhlgymnastik beckenboden rueckbildung mobility bodyfit bodyworkout crossfit hiit bootcamp spinning step tabata bodypump
   kundalini vinyasa hatha yin yogakurs joogaa jogatanfolyam jogi joogatunti yogalates sophrologie mindfulness achtsamkeit klangschalen klangreise breathing
   tornaora torna gerinctorna senaman sveikatos vingrosana cwiczenia gimnastyka rozciaganie cvicenia zdrave telovadba vadba vjezbanje funktionstraining zirkeltraining
   faszientraining nordicwalking gesundheitssport sturzpraevention wellbeing`,
  outdoors: `outdoor wanderung wandertag wandern hike hiking walk spaziergang spazieren winterwanderung schneeschuhwanderung schneeschuhwandern fackelwanderung
   escursione passeggiata camminata randonnee balade senderismo caminhada excursion ruta wandeling wandeltocht pochod vystup vyslap vychazka
   turisticky prechadzka turistika tura kirandulas pohod vaellus vandring radtour bike cyklovylet nature natur natura garden garten
   naturfuehrung wildlife vogel birding skitour rodeln mountain berg hory nachtwaechterfuehrung baumschnitt baumschnittkurs obstbaum klettern
   kayak camping stargazing sterne botanik
   wandergruppe wanderwoche familienwanderung kraeuterwanderung vollmondwanderung nachtwanderung silvesterwanderung neujahrswanderung bergtour bergmesse almabtrieb alm klettersteig
   bergwandern wanderfahrt wanderreise gletscher hoehle fossilien exkursion vogelstimmen vogelwanderung vogelbeobachtung voegel birdwatching birds birding wildtiere fledermaeuse
   bienen imker imkerei gaertnern gartentag pflanzentausch pflanzenmarkt waldbaden waldspaziergang wald forest foret bosque bosco skog metsa radwanderung radausflug radeln cycling
   velotour snowshoe raquettes ciaspolata ciaspole trekking excursiones escursioni escursionismo caminata caminhadas passejada excursio marche promenade promenades decouverte sortie
   nature ornithologique fakkeltocht wandelen wandeltochten wandelclub lichtjeswandeling natuurwandeling natuurpunt fietstocht vandringer tur fjelltur skitur retki retkeily
   luontoretki luonto matka turazas gyalogtura termeszetjaras teljesitmenytura rajd rajdy wycieczka wycieczki spacer spacery prochazka prochazky vylet vylety turisticka turisticke pohodovy
   planinarenje planinski pohodi izlet izleti drumetie excursie parg jams zygis matkamine sternwarte sternfuehrung sternenhimmel astronomie astronomy asteronomia telescope picknick
   picnic zoo tierpark alpaka alpakawanderung ponyreiten fishing angeln fischen ausflug ausfluege busreise tagesausflug tagesfahrt daytrip zajezd zajazd viaje viajes gita`,
};

/** Town hall business: closed offices, waste, tenders, forms, page furniture. */
export const NO_EVENT_WORDS = `muell muellabfuhr abfall abfuhr restmuell biomuell altpapier sperrmuell gelbe tonne tonnen entsorgung kompost recycling recycle garbage trash waste
  pickup rifiuti raccolta differenziata svuotamento dechets collecte encombrants poubelles residuos basura recogida lixo recolha odpad odpady odpadu smieci svoz odvoz zvoz komunalny
  afval ophaling restafval huisvuil sopbil jatteet hulladek hulladekszallitas lomtalanitas szemet smece odvozov atkritumu gunoi christbaumabholung
  geschlossen schliessung schliesstag schliesszeiten closed closure closes chiuso chiusura chiusi ferme fermeture fermes cerrado cierre encerrado encerramento gesloten sluiting
  uzavreny uzavrene uzavreno zavreno zatvorene zatvoreny zaprto zamkniete zamkniety nieczynne nieczynny zarva zatvoreno stangt lukket suljettu inchis slegts dovolena dovolenka
  oeffnungszeiten offnungszeiten openinghours hours orari orario horaires horaire horario horarios openingsuren openingstijden otvaracie oteviraci hodiny godziny nyitvatartas aukioloajat apningstider
  opnunartimar observance feiertag bankholiday
  gemeinderat gemeinderatssitzung stadtrat ratssitzung ausschuss ausschusssitzung sitzung sitzungen council committee commission meeting hearing agenda minutes ordinance
  zoning budget finance finances planning consiglio comunale giunta conseil municipal seance ordinaire pleno ayuntamiento camara gemeenteraad raadsvergadering raadscommissie zastupitelstvo
  zastupitelstva zastupitelstvo rada rady zasadnutie zasedani uznesenie uznesenia usneseni testuleti kepviselo kunnanhallitus valtuusto hallitus kommunfullmaktige kommunestyre sedinta hotarare hcl
  bando bandi gara avviso avvisi concorso graduatoria ausschreibung stellenausschreibung stellenangebot vacature vacatures vacancy vacancies jobs offre emploi licitacion convocatoria
  licitacao edital oferta pracy nabor przetarg vyberove konani vyberove rizeni palyazat posao natjecaj razpis javni anunt konkurs hankinta
  formular formulare formulario formularios formulaire form forms antrag antraege anmeldung registration registrierung inschrijving inscripciones download downloads pdf dokumente
  documenti documents dokumenty reglamento regolamento reglement verordnung bekanntmachung kundmachung kundmachungen amtsblatt amtstafel obwieszczenie ogloszenie ogloszenia oznameni oznamenie
  vyhlaska uredni uradna deska hirdetmeny kozlemeny obvestilo obavijest ertesites tiedote kungorelse kunngjoring meddelande
  steuer steuern gebuehren tax taxes tariffe tassa imu tari impot impots impuestos belasting belastingen poplatok poplatky podatek podatki ado gebuehr zahlung bezahlen betaling
  betalingen facture rechnung invoice cuota faktura fakturacia efaktura subsidie subsidies foerderung foerderungen zuschuss contributi subvention subventions subvenciones dotacja dotacje dotace
  
  stromabschaltung abschaltung wasserabschaltung sperre strassensperre strassensperrung umleitung baustelle bauarbeiten roadworks parking parkplatz parkverbot travaux circulation
  stationnement viabilita lavori asfalto vypadek preruseni prerusenie odstavka elektriny elektrickej elektricke wylaczenie pradu utrudnienia vodovod wegenwerken werken
  warnung warning alert allerta ostrzezenie vystraha meteorologiczne meteorologica cod upozorneni upozornenie wichtig wazne 
  suche suchen search buscar buscador rechercher cerca zoeken szukaj hledat vyhladavanie kereses kontakt contact contatti contacto impressum datenschutz privacy cookie cookies login menu
  linkek weiterlesen weitere weiteres informacja informacje informace informacie informationen download webseite website newsletter newsy aktuality aktualnosci
  novinky news notizie notizia noticias noticia nieuws nyheter uutiset hirek novice vijesti stiri nachrichten artikel archiv archive startseite homepage
  sprechstunde sprechstunden sprechtag beratung beratungsstelle rechtsauskunft rechtsberatung energieberatung bauberatung notdienst aerztenotdienst apotheke apotheken wahl wahlen
  election elections elezioni volby wybory valasztas izbori elecciones hundesteuer personalausweis reisepass meldeamt standesamt fundbuero schadstoffsammlung schadstoffmobil`;

const TOPIC_OF = new Map<string, Topic>();
for (const t of TOPICS) for (const w of TOPIC_WORDS[t].split(/\s+/)) TOPIC_OF.set(fold(w), t);
const CLUE_OF = new Map<string, Topic | 'none'>(TOPIC_OF);
for (const w of NO_EVENT_WORDS.split(/\s+/)) if (!CLUE_OF.has(fold(w))) CLUE_OF.set(fold(w), 'none');

/** What a word gives away: known itself, or ending or beginning with a known one. */
export function wordClues(word: string): string[] {
  const whole = CLUE_OF.get(word);
  if (whole) return [`=${whole}`];
  const out: string[] = [];
  const most = Math.min(word.length - 1, 14);
  for (let n = most; n >= 4; n--) {
    const t = CLUE_OF.get(word.slice(-n));
    if (t) { out.push(`${n >= 5 ? 'E' : 'e'}${t}`); break; }
  }
  for (let n = most; n >= 5; n--) {
    const t = CLUE_OF.get(word.slice(0, n));
    if (t) { out.push(`B${t}`); break; }
  }
  return out;
}

/** Names town hall business, and nothing that people go to. */
export function soundsOfficial(title: string): boolean {
  const clues = fold(title).split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1).flatMap(wordClues);
  return clues.some(c => c.endsWith('none')) && !clues.some(c => c.startsWith('=') && c !== '=none');
}

// As a label these cover everything a town puts on, or are part of a place's name.
const SAYS_NOTHING = new Set(['kultur', 'kultura', 'culture', 'cultura', 'art', 'party', 'kurs', 'messe', 'frauen', 'verein', 'nature', 'natura', 'festival', 'berg', 'mountain', 'garden', 'garten', 'fuhrung', 'fuehrung', 'tour', 'visita', 'guided', 'hory', 'ball', 'more', 'geschichte', 'history', 'historia', 'jubilaum', 'ausflug',
  // Who it is for, not what it is.
  'family', 'familie', 'familien', 'kinder', 'kids', 'children', 'enfants', 'bambini', 'ninos', 'deti', 'gyerek', 'jugend', 'jugendliche', 'youth', 'teens', 'eltern', 'senioren', 'seniors', 'anziani', 'mayores']);

/**
 * The topic a website's own label names, "Koncert" or "Essen & Trinken". Undefined
 * when it names none, or several: a list of all categories is not a label.
 */
export function topicOfLabel(label: string | undefined): Topic | undefined {
  if (!label) return undefined;
  const words = fold(label).split(/[^\p{L}]+/u).filter(w => w.length > 2);
  if (words.length > 5) return undefined;
  const topics = new Set(words.filter(w => !SAYS_NOTHING.has(w)).map(w => TOPIC_OF.get(w)).filter(Boolean));
  return topics.size === 1 ? [...topics][0] : undefined;
}
