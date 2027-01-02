/**
 * Extra accepted words for the games (mainly Word Chain, which rejects
 * anything isWord() does not know).
 *
 * assets/words.json is an older British-spelling dictionary: it has no
 * whatsapp/wifi/offline, no weekdays/months (capitalised in the source),
 * no American spellings (center/behavior/favorite), and none of the
 * modern, Nigerian or slang words people actually type in a GC. Those
 * were coming back as "not in my dictionary", so they live here.
 *
 * Acceptance only: game ANSWERS still come from the clean `common` list
 * in assets/words.json, so nothing here can be picked as a hangman /
 * wordle / grid answer. Keep this list clean too — no profanity, no
 * slurs (checked in scripts/smoke.js).
 */
const EXTRA = `
monday tuesday wednesday thursday friday saturday sunday
january february march april june july august september october november december
christmas easter ramadan eid sallah hajj umrah halloween valentine
africa europe asia america oceania antarctica nigeria nigerian nigerians ghana ghanaian
kenya kenyan cameroon cameroonian liberia liberian sierra leone gambia gambian
senegal senegalese mali malian niger nigerien chad chadian togo togolese benin beninese
burkina faso ivory coast ethiopia ethiopian somalia somalian sudan sudanese
egypt egyptian morocco moroccan algeria algerian tunisia tunisian libya libyan
angola angolan mozambique zambia zambian zimbabwe zimbabwean botswana namibia namibian
tanzania tanzanian uganda ugandan rwanda rwandan burundi malawi malawian madagascar
congo congolese gabon gabonese guinea guinean mauritania mauritanian eritrea djibouti
english french spanish portuguese arabic hausa yoruba igbo pidgin swahili amharic
german italian dutch russian chinese japanese korean hindi urdu bengali punjabi
lagos abuja kaduna enugu ibadan kano jos warri calabar uyo abakaliki awka onitsha
owerri osogbo akure ilorin abeokuta maiduguri sokoto katsina bauchi yola gombe
damaturu jalingo lafia lokoja minna gusau dutse abia adamawa anambra bayelsa borno
delta ebonyi edo ekiti imo jigawa kebbi kogi kwara nasarawa ogun ondo osun oyo
plateau rivers taraba yobe zamfara akwa ibom cross river fct
london paris berlin madrid rome lisbon amsterdam brussels vienna zurich geneva
dublin edinburgh glasgow cardiff belfast manchester liverpool birmingham leeds
sheffield bristol newcastle sunderland leicester coventry bradford nottingham
newyork chicago houston phoenix philadelphia sanantonio sandiego dallas austin
jacksonville fortworth columbus charlotte indianapolis sanfrancisco seattle denver
boston nashville baltimore milwaukee albuquerque tucson fresno sacramento kansas
atlanta miami oakland minneapolis cleveland wichita arlington tampa tulsa honolulu
toronto montreal vancouver calgary ottawa edmonton winnipeg quebec halifax
sydney melbourne brisbane perth adelaide canberra hobart darwin auckland wellington
mumbai delhi bangalore hyderabad chennai kolkata pune ahmedabad jaipur lucknow
karachi lahore islamabad dhaka chittagong kathmandu colombo kabul tehran baghdad
riyadh jeddah dubai doha kuwait muscat manama beirut damascus jerusalem telaviv
cairo algiers tunis tripoli khartoum addis ababa nairobi kampala daressalaam lusaka
harare maputo luanda kinshasa brazzaville libreville yaounde abidjan accra dakar
bamako ouagadougou niamey ndjamena bangui mogadishu asmara djibouti
tokyo osaka kyoto nagoya yokohama kobe fukuoka sapporo sendai hiroshima
beijing shanghai guangzhou shenzhen chengdu wuhan xian hangzhou nanjing tianjin
seoul busan incheon daegu daejeon gwangju suwon ulsan
bangkok jakarta manila kualalumpur singapore hanoi hochiminh saigon yangon phnompenh vientiane
center centers centered centering behavior behaviors favorite favorites color colors
colored coloring theater theaters organization organizations organized organizing
recognize recognized recognizing realize realized realizing apologize apologized
apologizing memorize memorized minimize minimized maximize maximized utilize utilized
utilizing criticize criticized emphasize emphasized summarize summarized characterize
characterized familiarize familiarized hospitalize hospitalized specialize specialized
civilize civilized modernize modernized popularize popularized standardize standardized
jewelry jewelries pajamas pajama gray grays traveler travelers traveled traveling
traveller travellers travelled travelling cancelled canceling cancelling labeled
labeling labelled labelling modeled modeling modelled modelling fueled fueling
fuelled fuelling counseled counseling counselled counselling levelled levelling
centre centres centred centring behaviour behaviours favourite favourites colour
colours coloured colouring theatre theatres organisation organisations organised
organising recognising realising apologising memorising minimising maximising
utilising criticising emphasising summarising characterising specialising civilising
modernising popularising standardising jewellery pyjamas pyjama grey greys
marvelous marvelously checkered licorice plow plows
mold molds molded molding smolder smoldered donut donuts catalog catalogs dialog
dialogs program programs programmed programming programmer programmers
whatsapp instagram tiktok youtube facebook twitter snapchat telegram discord reddit
twitch spotify netflix google gmail chrome safari firefox android iphone samsung
xiaomi infinix tecno itel oppo vivo realme huawei nokia motorola pixel airpods
earbuds earbud bluetooth wifi offline online hotspot hotspots router routers modem
modems broadband fibre fiber data bundle bundles recharge recharges airtime airtimes
mtn glo airtel etisalat selfie selfies emoji emojis meme memes hashtag hashtags
viral trending follower followers following unfollow unfollowed subscribe subscribers
subscribed subscribing unboxing livestream livestreams livestreaming streamer streamers
podcast podcasts vlog vlogs vlogger vloggers influencer influencers creator creators
algorithm algorithms notification notifications screenshot screenshots wallpaper wallpapers
ringtone ringtones voicenote voicenotes statuses username usernames password passwords
login logins logout logouts signup signups signin signins webpage webpages website
websites homepage homepages browser browsers download downloads downloaded downloading
upload uploads uploaded uploading streaming streams streamed buffering lagging glitching
glitch glitches crash crashes crashed crashing reboot reboots rebooted restart restarts
restarted shutdown shutdowns update updates updated updating upgrade upgrades upgraded
upgrading install installs installed installing uninstall uninstalled app apps
application applications software hardware gadget gadgets smartphone smartphones laptop
laptops tablet tablets ipad ipads macbook macbooks desktop desktops keyboard keyboards
monitor monitors printer printers scanner scanners webcam webcams microphone microphones
speaker speakers headphone headphones earphone earphones earpiece earpieces charger
chargers cable cables adapter adapters adaptor adaptors usb hdmi ethernet internet
intranet extranet server servers hosting hosted hostings domain domains subdomain
subdomains database databases coding coder coders developer developers programming
javascript typescript python java kotlin swift rust golang php html css sql mysql
postgres postgresql mongodb redis firebase supabase vercel netlify github gitlab
bitbucket vscode cursor chatgpt openai gemini claude copilot chatbot chatbots
artificial intelligence machine learning metaverse crypto cryptocurrency cryptocurrencies
bitcoin ethereum solana dogecoin blockchain blockchains nft nfts defi token
tokens wallet wallets airdrop airdrops staking mining miner miners exchange exchanges
trading forex fintech opay palmpay moniepoint kuda piggyvest cowrywise flutterwave
paystack interswitch remita quickteller ussd transfer transfers debit debits credit
credits alert alerts balance balances account accounts savings loan loans borrow
borrowing borrower borrowers lender lenders interest interests salary salaries wages
payroll invoice invoices receipt receipts payment payments cashless atm atms banking
banker bankers pos machine machines
vibe vibes chilling chill flex flexing dripping drip swag slay slaying baddie baddies
peng gyal mandem fam bro bros sis bestie besties homie homies shawty bae boo crush
crushes situationship situationships ghosting ghosted breadcrumbing simp simping simps
thirsty fomo yolo lit dope bruh dude dudes rizz gyatt skibidi sigma chad alpha beta
omega aura auras mewing mogging mogged cope coping seething malding ratio ratioed
based cringe cringey delulu bussin capping facts periodt slaps banger bangers flames
lowkey highkey deadass frfr ong ngl tbh idk idc ikr smh lol lmao rofl omg btw fyi
asap diy innit aint yall gonna wanna gotta kinda sorta dunno lemme gimme
wahala abeg oya chai shey abi una wuna dey chop belle owambe owambes asoebi asoebis
agbada babariga kaftan danshiki isiagu gele geles fila alfa imam pastor pastors
japa sapa billing billings cruise cruiser cruisers pepper odogwu odogwus asampete
nwoke nwanyi biko daalu dalu ndeewo kedu bawo ekaabo sannu nagode lafiya kwana
wetin palava gbege kasala yawa belleful oyibo oyinbo ajebutter ajepako agbero agberos
danfo danfos keke okada okadas molue molues conductor conductors
jollof suya garri egusi amala fufu akara moimoi banga ewedu gbegiri zobo kunu kilishi
shawarma shawarmas indomie cocoyam cocoyams stockfish pomo shaki abodi fuku ofada
abacha ukwa ugba nkwobi bole puffpuff chinchin meatpie meatpies sausage eggroll
eggrolls buns doughnut doughnuts pancake pancakes waffle waffles malt maltina fanta
sprite pepsi coke cocacola schweppes fayrouz hollandia chivita burger burgers fries
pizza pizzas spaghetti noodles pasta macaroni plantain plantains yam yams cocoyam
cassava maize millet sorghum beans bean rice rices pepper peppers tomato tomatoes
onion onions garlic ginger turmeric curry thyme seasoning seasonings maggi knorr
jamb waec neco nabteb gce ssce jsce utme postutme phd msc bsc hnd ond nysc corper
corpers cds ppa orientation platoon platoons hostel hostels lodge lodges roommate
roommates coursemate coursemates lecturer lecturers professor professors department
departments faculty faculties semester semesters session sessions resumption resumed
lectures tutorials practicals labs library libraries textbook textbooks notebook
notebooks biro biros pencil pencils ruler rulers eraser erasers sharpener sharpeners
calculator calculators university universities polytechnic polytechnics college colleges
kindergarten creche matriculation convocation graduation graduations certificate
certificates diploma diplomas degree degrees masters doctorate thesis dissertation
dissertations assignment assignments homework classwork exams examination examinations
quiz quizzes test tests
premier league champions laliga bundesliga seriea ligue europa conference afcon
worldcup euros copa libertadores arsenal chelsea liverpool manchester tottenham
newcastle brighton westham everton leeds leicester wolves fulham brentford palace
villa forest bournemouth southampton ipswich sunderland burnley sheffield middlesbrough
coventry norwich watford stoke swansea cardiff hull derby birmingham blackburn preston
millwall luton plymouth oxford portsmouth wrexham barcelona madrid atletico sevilla
valencia villarreal betis sociedad athletic girona mallorca osasuna celta getafe
rayo alaves espanyol leganes valladolid bayern dortmund leipzig leverkusen stuttgart
frankfurt wolfsburg gladbach freiburg hoffenheim mainz augsburg bremen heidenheim
bochum kiel juventus inter milan napoli roma lazio atalanta fiorentina bologna
torino udinese genoa cagliari empoli lecce verona parma como venezia monza psg
marseille monaco lille lyon nice lens rennes nantes toulouse brest auxerre angers
reims montpellier strasbourg footballer footballers goalkeeper goalkeepers defender
defenders midfielder midfielders striker strikers winger wingers fullback fullbacks
centreback centrebacks centerback centerbacks offside offsides penalty penalties
freekick freekicks corner corners throwin throwins dribble dribbles dribbling tackle
tackles tackling header headers volley volleys bicycle kick kicks keeper keepers
anime manga manhwa manhua cosplay cosplayer cosplayers otaku senpai sensei naruto
boruto bleach onepiece dragonball jujutsu kaisen kimetsu chainsaw spy solo leveling
titan deathnote hunter fullmetal alchemist fairy black clover academia haikyuu kuroko
tokyo ghoul revengers kaiju dandadan frieren apothecary rezero overlord mushoku
tensei jobless reincarnation luffy zoro sanji nami usopp chopper robin franky brook
jinbe shanks kaido whitebeard blackbeard sabo garp akainu aokiji kizaru mihawk
doflamingo crocodile enel lucci sasuke sakura kakashi itachi madara obito minato
jiraiya tsunade orochimaru sarada mitsuki himawari hinata neji shikamaru choji kiba
shino tenten gai asuma kurenai anko yamato danzo hiruzen tobirama hashirama kaguya
hagoromo ashura indra goku vegeta gohan piccolo krillin bulma trunks goten frieza
cell buu beerus whis broly jiren hit cabba caulifla kale kefla toppo dyspo
afrobeats afropop amapiano hiphop rapper rappers singer singers vocalist vocalists
producer producers beat beats instrumental instrumentals album albums singles mixtape
mixtapes playlist playlists audiomack boomplay wizkid davido burnaboy rema tems
ayrastarr asake olamide phyno flavor tiwa savage yemi alade simi adekunle gold
fireboy omahlay shallipopi odumodublvck blaqbonez vector iceprince psquare dbang
donjazzy wande coal bankyw kcee harrysong timaya ruggedman eedris
generator generators inverter inverters solar solars panel panels battery batteries
fuel fuels petrol diesel kerosene cooker cookers stove stoves fridge fridges freezer
freezers television televisions radio radios bulb bulbs socket sockets switch switches
wire wires plumber plumbers electrician electricians carpenter carpenters mechanic
mechanics tailor tailors barber barbers hairdresser hairdressers makeup makeups
weddings burial burials naming namings dedication dedications thanksgiving thanksgivings
crusade crusades vigil vigils revival revivals convention conventions conference
conferences seminar seminars workshop workshops training trainings empowerment
empowerments church churches mosque mosques temple temples shrine shrines altar altars
bishop bishops reverend reverends evangelist evangelists prophet prophets apostle
apostles deacon deacons elder elders choir choirs usher ushers
covid coronavirus pandemic pandemics vaccine vaccines vaccination vaccinations sanitizer
sanitizers facemask facemasks lockdown lockdowns quarantine quarantines isolation
isolations therapy therapies therapist therapists anxiety anxieties depression
depressions stressed stressing burnout burnouts overwhelmed overwhelming traumatized
traumatised healing healings wellness fitness gym gyms workout workouts exercise
exercises yoga yogas meditation meditations mindfulness diet diets dieting fasting
fastings keto ketos vegan vegans vegetarian vegetarians protein proteins calorie
calories carbs carbohydrate carbohydrates hospital hospitals clinic clinics pharmacy
pharmacies doctor doctors nurse nurses patient patients surgery surgeries surgeon
surgeons dentist dentists optician opticians physiotherapy physiotherapist
remote remotely hybrid hybrids onsite freelancing freelancer freelancers gig gigs
hustle hustles hustling grind grinds grinding startup startups founder founders
cofounder cofounders entrepreneur entrepreneurs business businesses marketing marketings
branding brandings sales selling seller sellers buyer buyers customer customers client
clients vendor vendors supplier suppliers delivery deliveries dispatch dispatches rider
riders courier couriers logistics warehousing inventory inventories retail retails
wholesale wholesales ecommerce shopify woocommerce wordpress blogger bloggers
dont cant wont didnt doesnt isnt arent wasnt werent havent hasnt hadnt couldnt
shouldnt wouldnt im ive ill id youre youve youll youd hes shes its were weve well
wed theyre theyve theyll theyd thats whats heres theres wheres whens whys hows lets
wow yay yippee oops ouch omo ehn ehen ahah aha hehe haha
`;

const EXTRA_WORDS = [...new Set(EXTRA.split(/\s+/).filter(Boolean))];

module.exports = { EXTRA_WORDS };
