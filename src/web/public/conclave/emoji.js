/**
 * @fileoverview Emoji for the chat (Mattermost parity C3): a curated set with shortcode names, used by the
 * emoji picker (reactions and the composer), `:shortcode:` autocomplete, and `:name:` in message text.
 * Pure data and helpers, no DOM.
 */

// Category, then "emoji name alias…" entries separated by "|". The first name is the :shortcode:.
const RAW = [
  [
    'Smileys',
    '😀 grinning|😃 smiley|😄 smile|😁 grin|😆 laughing satisfied|😅 sweat_smile|🤣 rofl|😂 joy|🙂 slightly_smiling_face|🙃 upside_down_face|😉 wink|😊 blush|😇 innocent|🥰 smiling_face_with_hearts|😍 heart_eyes|🤩 star_struck|😘 kissing_heart|😋 yum|😛 stuck_out_tongue|😜 stuck_out_tongue_winking_eye|🤪 zany_face|🤑 money_mouth_face|🤗 hugs|🤭 hand_over_mouth|🤫 shushing_face|🤔 thinking|🤐 zipper_mouth_face|🤨 raised_eyebrow|😐 neutral_face|😑 expressionless|😶 no_mouth|😏 smirk|😒 unamused|🙄 roll_eyes|😬 grimacing|😌 relieved|😔 pensive|😪 sleepy|😴 sleeping|😷 mask|🤒 face_with_thermometer|🤕 face_with_head_bandage|🤢 nauseated_face|🤧 sneezing_face|🥵 hot_face|🥶 cold_face|😵 dizzy_face|🤯 exploding_head|🥳 partying_face|😎 sunglasses cool|🤓 nerd_face|🧐 monocle_face|😕 confused|😟 worried|🙁 slightly_frowning_face|😮 open_mouth|😲 astonished|😳 flushed|🥺 pleading_face|😦 frowning|😧 anguished|😨 fearful|😰 cold_sweat|😥 disappointed_relieved|😢 cry|😭 sob|😱 scream|😖 confounded|😣 persevere|😞 disappointed|😓 sweat|😩 weary|😫 tired_face|🥱 yawning_face|😤 triumph|😡 rage|😠 angry|🤬 cursing_face|💀 skull|💩 poop|🤡 clown_face|👻 ghost|👽 alien|🤖 robot',
  ],
  [
    'People',
    '👋 wave|🤚 raised_back_of_hand|✋ hand raised_hand|🖖 vulcan_salute|👌 ok_hand|🤌 pinched_fingers|✌️ v victory|🤞 crossed_fingers|🤟 love_you_gesture|🤘 metal|🤙 call_me_hand|👈 point_left|👉 point_right|👆 point_up_2|👇 point_down|☝️ point_up|👍 +1 thumbsup like|👎 -1 thumbsdown|✊ fist|👊 punch|🤛 fist_left|🤜 fist_right|👏 clap|🙌 raised_hands|👐 open_hands|🤲 palms_up_together|🤝 handshake|🙏 pray thanks|✍️ writing_hand|💪 muscle strong|🧠 brain|👀 eyes looking|👁️ eye|🫡 saluting_face|🤷 shrug|🤦 facepalm|🙋 raising_hand|🙇 bow|💁 tipping_hand_person|🙆 ok_person|🙅 no_good|🧑‍💻 technologist|👩‍💻 woman_technologist|👨‍💻 man_technologist|🕵️ detective|👷 construction_worker|🧙 mage|🦸 superhero',
  ],
  [
    'Nature',
    '🐶 dog|🐱 cat|🐭 mouse|🦊 fox_face|🐻 bear|🐼 panda_face|🐨 koala|🐯 tiger|🦁 lion|🐮 cow|🐷 pig|🐸 frog|🐵 monkey_face|🙈 see_no_evil|🙉 hear_no_evil|🙊 speak_no_evil|🐔 chicken|🐧 penguin|🐦 bird|🦉 owl|🦄 unicorn|🐝 bee|🐛 bug|🦋 butterfly|🐌 snail|🐢 turtle|🐍 snake|🐙 octopus|🐳 whale|🐬 dolphin|🦈 shark|🌵 cactus|🌲 evergreen_tree|🌳 deciduous_tree|🌴 palm_tree|🌱 seedling|🌿 herb|🍀 four_leaf_clover|🍁 maple_leaf|🌸 cherry_blossom|🌹 rose|🌻 sunflower|🌞 sun_with_face|🌙 crescent_moon|⭐ star|🌟 star2|✨ sparkles|⚡ zap lightning|🔥 fire lit|🌈 rainbow|☀️ sunny|☁️ cloud|🌧️ cloud_with_rain|❄️ snowflake|🌊 ocean wave_water',
  ],
  [
    'Food',
    '🍎 apple|🍌 banana|🍉 watermelon|🍇 grapes|🍓 strawberry|🍒 cherries|🍑 peach|🍍 pineapple|🥑 avocado|🍅 tomato|🌶️ hot_pepper|🌽 corn|🥕 carrot|🍞 bread|🧀 cheese|🍳 fried_egg|🥓 bacon|🍔 hamburger|🍟 fries|🍕 pizza|🌭 hotdog|🌮 taco|🍜 ramen|🍣 sushi|🍚 rice|🍰 cake|🎂 birthday|🍩 doughnut|🍪 cookie|🍫 chocolate_bar|🍿 popcorn|☕ coffee|🍵 tea|🍺 beer|🍻 beers|🥂 clinking_glasses|🍷 wine_glass|🧃 beverage_box',
  ],
  [
    'Activity',
    '⚽ soccer|🏀 basketball|🏈 football|⚾ baseball|🎾 tennis|🏐 volleyball|🎱 8ball|🏓 ping_pong|🏆 trophy|🥇 1st_place_medal|🥈 2nd_place_medal|🥉 3rd_place_medal|🏅 medal|🎯 dart bullseye|🎮 video_game|🎲 game_die|🧩 jigsaw|🎨 art|🎬 clapper|🎤 microphone|🎧 headphones|🎵 musical_note|🎶 notes|🎸 guitar|🎉 tada party|🎊 confetti_ball|🎈 balloon|🎁 gift|🎀 ribbon',
  ],
  [
    'Travel',
    '🚗 car|🚕 taxi|🚌 bus|🚑 ambulance|🚒 fire_engine|🚓 police_car|🏎️ racing_car|🚲 bike|🛵 motor_scooter|🚂 steam_locomotive|✈️ airplane|🚀 rocket ship launch|🛸 flying_saucer|🚁 helicopter|⛵ boat|🚢 ship|⚓ anchor|🗺️ world_map|🧭 compass|🏠 house|🏢 office|🏭 factory|🏗️ building_construction|🌍 earth_africa|🌎 earth_americas|🌏 earth_asia|🗽 statue_of_liberty|🏝️ desert_island|⛰️ mountain|🌋 volcano',
  ],
  [
    'Objects',
    '⌚ watch|📱 iphone phone|💻 computer laptop|⌨️ keyboard|🖥️ desktop_computer|🖨️ printer|🖱️ computer_mouse|💾 floppy_disk|💿 cd|📷 camera|🎥 movie_camera|📺 tv|📻 radio|⏰ alarm_clock|⏳ hourglass_flowing_sand|⌛ hourglass|🔋 battery|🔌 electric_plug|💡 bulb idea|🔦 flashlight|🕯️ candle|💸 money_with_wings|💰 moneybag|💳 credit_card|💎 gem|🔧 wrench|🔨 hammer|🛠️ hammer_and_wrench|⚙️ gear|🔩 nut_and_bolt|🧰 toolbox|🧲 magnet|🔬 microscope|🔭 telescope|📡 satellite|💉 syringe|💊 pill|🧪 test_tube|🧬 dna|🔑 key|🗝️ old_key|🔒 lock|🔓 unlock|📦 package|📫 mailbox|✉️ email envelope|📝 memo pencil_note|📄 page_facing_up|📃 page_with_curl|📊 bar_chart|📈 chart_with_upwards_trend|📉 chart_with_downwards_trend|📋 clipboard|📌 pushpin|📎 paperclip|✂️ scissors|🗑️ wastebasket|📅 date calendar|📁 file_folder|📚 books|📖 book|🔖 bookmark|🏷️ label|🔍 mag search|🔗 link',
  ],
  [
    'Symbols',
    '❤️ heart|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|💜 purple_heart|🖤 black_heart|🤍 white_heart|💔 broken_heart|💯 100|💢 anger|💥 boom|💫 dizzy|💬 speech_balloon|💭 thought_balloon|🗯️ right_anger_bubble|💤 zzz|✅ white_check_mark done|☑️ ballot_box_with_check|✔️ heavy_check_mark|❌ x|❎ negative_squared_cross_mark|➕ heavy_plus_sign|➖ heavy_minus_sign|❓ question|❗ exclamation|‼️ bangbang|⚠️ warning|🚫 no_entry_sign|⛔ no_entry|🔴 red_circle|🟠 orange_circle|🟡 yellow_circle|🟢 green_circle|🔵 large_blue_circle|🟣 purple_circle|⚫ black_circle|⚪ white_circle|🔺 small_red_triangle|🔻 small_red_triangle_down|▶️ arrow_forward|⏸️ pause_button|⏹️ stop_button|⏩ fast_forward|🔁 repeat|🔄 arrows_counterclockwise|⬆️ arrow_up|⬇️ arrow_down|⬅️ arrow_left|➡️ arrow_right|🆗 ok|🆕 new|🆒 cool_button|🆘 sos|🔔 bell|🔕 no_bell|🎵 music|♻️ recycle|⭕ o|🏁 checkered_flag|🚩 triangular_flag_on_post',
  ],
];

/** [{ emoji, name, names, cat }] in picker order. */
export const EMOJI = RAW.flatMap(([cat, list]) =>
  list.split('|').map((e) => {
    const [emoji, ...names] = e.split(' ');
    return { emoji, name: names[0], names, cat };
  })
);
export const EMOJI_CATS = RAW.map(([cat]) => cat);

const BY_NAME = new Map(EMOJI.flatMap((e) => e.names.map((n) => [n, e.emoji])));

/** Pure: the emoji for a :shortcode: name, or undefined. */
export const emojiFor = (name) => BY_NAME.get(name.toLowerCase());

/** Pure: entries whose names start with (or contain, after those) `q`, best first. */
export function searchEmoji(q, limit = 60) {
  const s = q.trim().toLowerCase().replace(/^:/, '');
  if (!s) return EMOJI.slice(0, limit);
  const starts = EMOJI.filter((e) => e.names.some((n) => n.startsWith(s)));
  const has = EMOJI.filter((e) => !starts.includes(e) && e.names.some((n) => n.includes(s)));
  return [...starts, ...has].slice(0, limit);
}

/** Pure: the text is exactly one emoji (what the server accepts as a reaction). */
export function isOneEmoji(t) {
  return /^(?:\p{Extended_Pictographic}|[#*0-9]️?⃣)(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic}️?)*$/u.test(t);
}

/** Pure: `:name:` shortcodes in text replaced by their emoji (unknown names stay as written). */
export function replaceShortcodes(text) {
  return text.replace(/:([a-z0-9_+-]{1,40}):/gi, (all, n) => emojiFor(n) ?? all);
}

/** Pure: the `:name` being typed just before the caret (2+ letters), as { start, query }, or null. */
export function shortcodeQuery(text, caret) {
  const m = /(^|\s):([a-z0-9_+-]{2,40})$/i.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}
