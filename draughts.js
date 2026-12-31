// English draughts / American checkers, 8x8. White starts, men move/capture
// forward, kings move/capture one diagonal step/jump; capture is compulsory.
const square=(x,y)=>String.fromCharCode(97+x)+(8-y);
const coords=s=>[s.charCodeAt(0)-97,8-Number(s[1])];
const inside=(x,y)=>x>=0&&x<8&&y>=0&&y<8;
const other=c=>c==='w'?'b':'w';
const directions=p=>p.type==='k'?[[-1,-1],[1,-1],[-1,1],[1,1]]:[[-1,p.color==='w'?-1:1],[1,p.color==='w'?-1:1]];
const promoted=(p,y)=>p.type==='p'&&(p.color==='w'?y===0:y===7);
export class Draughts{
  constructor(position=null,turn='w'){
    this.variant='draughts';this.board=new Map();this.side=turn;this.quiet=0;this.positions=new Map();
    if(position){for(const [sq,p] of Object.entries(position))this.board.set(sq,{...p});}
    else for(let y=0;y<8;y++)for(let x=0;x<8;x++)if((x+y)%2&&(y<3||y>4))this.board.set(square(x,y),{type:'p',color:y<3?'b':'w'});
    this.positions.set(this.fen(),1);
  }
  get(sq){return this.board.get(sq);}
  turn(){return this.side;}
  fen(){return this.side+':'+[...this.board].sort(([a],[b])=>a.localeCompare(b)).map(([s,p])=>s+p.color+p.type).join(',');}
  capturePaths(board,from,p,path=[],captures=[]){
    const [x,y]=coords(from),out=[];
    for(const [dx,dy] of directions(p)){
      const tx=x+2*dx,ty=y+2*dy;if(!inside(tx,ty))continue;
      const mid=square(x+dx,y+dy),to=square(tx,ty),victim=board.get(mid);
      if(!victim||victim.color===p.color||board.has(to))continue;
      const next=new Map(board);next.delete(from);next.delete(mid);next.set(to,p);
      const route=[...path,to],taken=[...captures,mid];
      // In English draughts crowning ends the turn, even if a king could jump further.
      const tails=promoted(p,ty)?[]:this.capturePaths(next,to,p,route,taken);
      if(tails.length)out.push(...tails);else out.push({path:route,captures:taken});
    }
    return out;
  }
  allMoves(){
    const captures=[],ordinary=[];
    for(const [from,p] of this.board){
      if(p.color!==this.side)continue;
      for(const m of this.capturePaths(this.board,from,p)){
        const to=m.path.at(-1);captures.push({...m,from,to,color:p.color,san:[from,...m.path].join('x')});
      }
      const [x,y]=coords(from);
      for(const [dx,dy] of directions(p)){
        if(!inside(x+dx,y+dy))continue;const to=square(x+dx,y+dy);if(this.board.has(to))continue;
        ordinary.push({from,to,path:[to],captures:[],color:p.color,san:from+'-'+to});
      }
    }
    return captures.length?captures:ordinary;
  }
  moves({square:from}={}){return this.allMoves().filter(m=>!from||m.from===from);}
  isCheckmate(){return this.allMoves().length===0;}
  isDraw(){return !this.isCheckmate()&&(this.quiet>=80||(this.positions.get(this.fen())||0)>=3);}
  isGameOver(){return this.isCheckmate()||this.isDraw();}
  inCheck(){return false;}
  move({from,to,path}){
    if(this.isGameOver())throw Error('Game over');
    const m=this.moves({square:from}).find(m=>m.to===to&&JSON.stringify(m.path)===JSON.stringify(path));if(!m)throw Error('Illegal move');
    const p=this.board.get(from),crown=promoted(p,coords(to)[1]);
    this.board.delete(from);for(const s of m.captures)this.board.delete(s);
    this.board.set(to,{color:p.color,type:crown?'k':p.type});
    this.side=other(this.side);this.quiet=m.captures.length||p.type==='p'?0:this.quiet+1;
    const key=this.fen();this.positions.set(key,(this.positions.get(key)||0)+1);return m;
  }
}
