import { Chess } from './vendor/chess.js';
export function squareFor(i,flipped=false){
  if(!Number.isInteger(i)||i<0||i>63)throw new Error('Invalid square');
  const index=flipped?63-i:i;
  return String.fromCharCode(97+index%8)+(8-Math.floor(index/8));
}
export function validMove(game,from,to,promotion){
  if(game.isGameOver())throw new Error('Game over');
  const move=game.moves({square:from,verbose:true}).find(m=>m.to===to&&(m.promotion||undefined)===promotion);
  if(!move)throw new Error('Illegal move');
  return {from:move.from,to:move.to,san:move.san,color:move.color,...(move.promotion?{promotion:move.promotion}:{})};
}
export function replay(entries){
  if(!Array.isArray(entries))throw new Error('Invalid history');
  const game=new Chess();
  for(const entry of entries){
    const move=validMove(game,entry.from,entry.to,entry.promotion);
    if(move.san!==entry.san||move.color!==entry.color||typeof entry.message!=='string'||entry.message.length>1000)throw new Error('Invalid game record');
    game.move({from:move.from,to:move.to,...(move.promotion?{promotion:move.promotion}:{})});
  }
  return game;
}
