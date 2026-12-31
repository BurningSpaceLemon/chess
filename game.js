import { Chess } from './vendor/chess.js';
import { Draughts } from './draughts.js';
export const variantOf=room=>room?.variant==='draughts'?'draughts':'chess';
export const newGame=variant=>variant==='draughts'?new Draughts():new Chess();
export function squareFor(i,flipped=false){
  if(!Number.isInteger(i)||i<0||i>63)throw new Error('Invalid square');
  const index=flipped?63-i:i;
  return String.fromCharCode(97+index%8)+(8-Math.floor(index/8));
}
export function validMove(game,from,to,promotion,path){
  if(game.isGameOver())throw new Error('Game over');
  const isDraughts=game.variant==='draughts';
  if(isDraughts?(!Array.isArray(path)||promotion!==undefined):path!==undefined)throw Error('Invalid move format');
  const move=game.moves({square:from,verbose:true}).find(m=>m.to===to&&(isDraughts?JSON.stringify(m.path)===JSON.stringify(path):(m.promotion||undefined)===promotion));
  if(!move)throw new Error('Illegal move');
  return {from:move.from,to:move.to,san:move.san,color:move.color,...(move.promotion?{promotion:move.promotion}:{}),...(isDraughts?{path:move.path}:{})};
}
export function replay(entries,variant='chess'){
  if(!Array.isArray(entries))throw new Error('Invalid history');
  const game=newGame(variant);
  for(const entry of entries){
    const move=validMove(game,entry.from,entry.to,entry.promotion,entry.path);
    if(move.san!==entry.san||move.color!==entry.color||typeof entry.message!=='string'||entry.message.length>1000)throw new Error('Invalid game record');
    game.move({from:move.from,to:move.to,...(move.promotion?{promotion:move.promotion}:{}),...(move.path?{path:move.path}:{})});
  }
  return game;
}
