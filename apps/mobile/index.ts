// PowerSync's sync stream uses async iterators, which the phone's JavaScript engine needs this for.
import '@azure/core-asynciterator-polyfill';
import { registerRootComponent } from 'expo';
import App from './src/App';

registerRootComponent(App);
