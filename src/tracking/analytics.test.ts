import { describe, it, expect } from "vitest";
import { blankPlay, gameEntries, reviewSchema, seasonStats, summarize, type Kits, type Play, type Review } from "./analytics";
import type { Throw } from "./throws";
import type { ThrowOnField } from "./field-map";
import { parseYouTubeUrl } from "@/lib/youtube";

const run="a1012345-0000-4000-8000-123456789abc";
const id="00000000-0000-4000-8000-000000000123";
const review:Review={start:465,season:"2026",lightAttacks:"B",edits:[]};
const kits:Kits={1:{team:"A",code:"L1",jersey:"11",named:null},2:{team:"A",code:"L2",jersey:null,named:null},3:{team:"B",code:"D1",jersey:null,named:null}};
function pass(t:number,a=1,b=2):Throw {
  return {flightId:t,startSec:t,endSec:t+1,releaseSec:null,points:[],thrower:{playerId:null,trackId:a},
    receiver:{playerId:null,trackId:b},throwerCandidates:[],throwerPicked:false,receiverPicked:false,incomplete:false,nextThrower:null};
}
const play=(kind:Play["kind"],at:number,extra:Partial<Play>={}):Play=>({
  ...blankPlay(at,"manual:"+at),kind,team:"A",from:"L1",to:"L2",end:at+1,...extra,
});
const yard:ThrowOnField={flightId:465,m:10,from:[10,10],to:[19.144,10],nearLanding:null};
function entries(throws:Throw[],r=review,cuts:number[]=[]) {
  return gameEntries(run,r,kits,throws,[],new Map(throws.map(t=>[t.flightId,yard])),new Set(),new Set(),cuts);
}

describe("coach analytics",()=>{
  it("skips warmups, excludes cross-team guesses and duplicate flights, keeps a quick give and go",()=>{
    expect(parseYouTubeUrl("https://youtu.be/abcdefghijk?t=7m45s")?.startSec).toBe(465);
    const e=entries([pass(463),pass(465),pass(465.1),pass(468,2,1),pass(480,1,3)]);
    expect(e).toHaveLength(4);
    expect(e[1]!.reason).toBe("Same throw twice?");
    expect(summarize(e).teams.A).toMatchObject({attempts:2,completed:2,turnovers:0,mapped:2});
    expect(entries([pass(465),pass(468,2,1)])[0]?.reason).toBe("Receiver throws next");
    expect(entries([pass(465),pass(468,2,1)],review,[467])[0]?.reason).toBe("Check catch");
  });
  it("scores the passer before the assist, positive and negative yards, and excludes holds across cuts",()=>{
    const plays=[play("pull",465,{team:"B"}),play("complete",467,{gain:-5,lateral:12}),
      play("goal",470,{from:"L2",to:"L3",gain:15})];
    const {teams,players}=summarize(plays);
    expect(teams.A).toMatchObject({holds:1,goals:1,completed:2,net:10,negative:-5,positive:15,distance:13});
    expect(players.get("L1")?.hockey).toBe(1);
    expect(players.get("L2")).toMatchObject({hold:2,assists:1,receiving:-5});
    expect(summarize(plays,[469]).players.get("L2")?.holdsTimed).toBe(0);
  });
  it("switches signed yards only on reviewed goals and leaves unknown direction blank",()=>{
    const goal={...play("goal",465),key:run+":465:465:466"};
    const e=entries([pass(465),pass(468)],{...review,edits:[goal]});
    expect(e[0]?.gain).toBeCloseTo(10);
    expect(e[1]?.gain).toBeCloseTo(-10);
    expect(entries([pass(465)],{...review,lightAttacks:"unknown"})[0]?.gain).toBeNull();
    expect(entries([pass(468)],{...review,edits:[{...goal,key:run+":468:465:466"}]})[0]?.checked).toBe(false);
  });
  it("charges only the team for unclear outcomes, and gives a Callahan a D and a goal",()=>{
    const {teams,players}=summarize([play("drop",465),play("incomplete",480),play("callahan",500,{defender:"D1"})]);
    expect(teams.A.turnovers).toBe(3);
    expect(players.get("L1")?.turnovers).toBe(1);
    expect(players.get("L2")?.drops).toBe(1);
    expect(players.get("D1")).toMatchObject({ds:1,goals:1,callahans:1});
    expect(teams.B.goals).toBe(1);
    expect(reviewSchema.safeParse({...review,edits:[play("block",500)]}).success).toBe(false);
  });
  it("reads names from the tracks and the throw, never a second copy",()=>{
    const named:Kits={...kits,2:{...kits[2]!,named:id}};
    const saved={...play("complete",465,{key:run+":465:465:466",from:"L1",to:"L2"})};
    const [reviewed]=gameEntries(run,{...review,edits:[saved]},named,[pass(465)],[],new Map(),new Set(),new Set(),[]);
    expect(reviewed).toMatchObject({checked:true,from:"L1",to:id});
    const picked={...pass(465),thrower:{playerId:"00000000-0000-4000-8000-000000000999",trackId:1}};
    expect(gameEntries(run,{...review,edits:[saved]},named,[picked],[],new Map(),new Set(),new Set(),[])[0]?.from)
      .toBe("00000000-0000-4000-8000-000000000999");
  });
  it("adds up only named players across games, and only this run's plays",()=>{
    const book={...review,edits:[play("goal",465,{to:id}),play("goal",470,{to:id,key:"old:23"})]};
    const season=seasonStats([{review:book,runId:run},{review:book,runId:run}]);
    expect(season).toHaveLength(1);
    expect(season[0]?.[1].goals).toBe(2);
  });
});
